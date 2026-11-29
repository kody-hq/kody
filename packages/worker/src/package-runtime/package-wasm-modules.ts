import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { kv, r2 } from '@kody-internal/shared/effect/outbound.ts'
import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { loadPackageWasmDeniedSha256s } from './package-wasm-denylist.ts'
import { bundledWasmModuleDirectory } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	readWasmBinaryInfo,
	type WasmExportEntry,
	type WasmImportEntry,
} from '@kody-internal/shared/wasm-binary.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'

/** Inline Wasm bytes ride in the artifact KV value up to this size. */
export const packageWasmInlineModuleMaxBytes = 4 * 1024 * 1024
/** Inline Wasm across one artifact; past it, modules go to R2. */
export const packageWasmInlinePackageMaxBytes = 8 * 1024 * 1024

/** Throws for a sha256 on the admin Wasm denylist (`adminPackageWasmDeny`). */
export function assertPackageWasmSha256Allowed(
	sha256: string,
	denied: ReadonlySet<string>,
) {
	if (denied.has(sha256)) {
		throw new Error(`Package Wasm module ${sha256} is blocked.`)
	}
}

const bundledWasmModuleShaPattern = new RegExp(
	`(?:^|/)${bundledWasmModuleDirectory.replaceAll('.', '\\.')}/([0-9a-f]{64})\\.wasm$`,
)

/**
 * Checks a built module map against the denylist. Callers run it on every
 * request, after any build cache, so a denied binary stops serving within the
 * denylist cache TTL instead of when the build cache ages out.
 */
export const assertWorkerModulesWasmAllowed = Effect.fn(
	'package-wasm-modules.assertWorkerModulesWasmAllowed',
)(function* (
	env: Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
	modules: Record<string, unknown> | undefined,
) {
	const shas = Object.keys(modules ?? {}).flatMap(
		(modulePath) => bundledWasmModuleShaPattern.exec(modulePath)?.[1] ?? [],
	)
	if (shas.length === 0) return
	const denied = yield* loadPackageWasmDeniedSha256s(env)
	yield* Effect.try({
		try: () => {
			for (const sha256 of shas) assertPackageWasmSha256Allowed(sha256, denied)
		},
		catch: (error) => error,
	})
})

/**
 * Where a Wasm module's bytes live. `artifact` appears only in package-app
 * template copies: the bytes stay in the artifact value the template names,
 * so a template never stores a second copy.
 */
export type WasmModuleStorage =
	| { kind: 'inline'; base64: string }
	| { kind: 'r2'; key: string }
	| { kind: 'artifact'; kvKey: string }

export type WasmModuleRecord = {
	sha256: string
	byteSize: number
	storage: WasmModuleStorage
	/** Read from the bytes at publish, for review and policy. */
	imports?: Array<WasmImportEntry>
	exports?: Array<WasmExportEntry>
}

export type WasmModuleRecords = Record<string, WasmModuleRecord>

/** Serialized artifact module entry: a pointer into `wasmModules`. */
export type SerializedWasmModuleRef = { sha256: string }

/** Content-addressed key for a final Wasm object in `PACKAGE_WASM`. */
export function buildPackageWasmR2Key(sha256: string) {
	return `sha256/${sha256.slice(0, 2)}/${sha256}.wasm`
}

export function getPackageWasmBucket(env: Env) {
	const bucket = (env as Env & { PACKAGE_WASM?: R2Bucket }).PACKAGE_WASM
	if (!bucket) {
		throw new Error('Missing PACKAGE_WASM binding for package Wasm modules.')
	}
	return bucket
}

/** Read one Wasm object's bytes from `PACKAGE_WASM` and check its hash. */
export const readPackageWasmObject = Effect.fn(
	'package-wasm-modules.readPackageWasmObject',
)(function* (input: { env: Env; key: string; sha256: string }) {
	const object = yield* r2('package_wasm.get', () =>
		getPackageWasmBucket(input.env).get(input.key),
	)
	if (!object) {
		return yield* Effect.fail(
			new Error(`Package Wasm object "${input.key}" is missing.`),
		)
	}
	const bytes = yield* r2('package_wasm.array_buffer', () =>
		object.arrayBuffer(),
	)
	yield* assertWasmSha256(bytes, input.sha256)
	return bytes
})

const assertWasmSha256 = Effect.fnUntraced(function* (
	bytes: ArrayBuffer,
	sha256: string,
) {
	const actual = yield* legacy('sha256Hex', () => sha256Hex(bytes))
	if (actual !== sha256) {
		return yield* Effect.fail(
			new Error(
				`Package Wasm module ${sha256} failed its integrity check (got ${actual}).`,
			),
		)
	}
})

/**
 * Store one in-memory Wasm module: small modules inline as base64, larger
 * ones as content-addressed `PACKAGE_WASM` objects. The R2 object is written
 * before the pointer is returned, so a stored artifact never names bytes that
 * do not exist.
 */
export const writeWasmModuleRecord = Effect.fn(
	'package-wasm-modules.writeWasmModuleRecord',
)(function* (input: {
	env: Env
	bytes: ArrayBuffer
	records: WasmModuleRecords
}): Effect.fn.Return<SerializedWasmModuleRef, unknown> {
	const sha256 = yield* legacy('sha256Hex', () => sha256Hex(input.bytes))
	if (input.records[sha256]) return { sha256 }
	const denied = yield* loadPackageWasmDeniedSha256s(input.env)
	yield* Effect.try({
		try: () => assertPackageWasmSha256Allowed(sha256, denied),
		catch: (error) => error,
	})
	const { imports, exports } = readWasmBinaryInfo(new Uint8Array(input.bytes))
	const byteSize = input.bytes.byteLength
	const inlineBytes = Object.values(input.records).reduce(
		(sum, record) =>
			record.storage.kind === 'inline' ? sum + record.byteSize : sum,
		0,
	)
	if (
		byteSize <= packageWasmInlineModuleMaxBytes &&
		inlineBytes + byteSize <= packageWasmInlinePackageMaxBytes
	) {
		input.records[sha256] = {
			sha256,
			byteSize,
			imports,
			exports,
			storage: {
				kind: 'inline',
				base64: bytesToBase64(new Uint8Array(input.bytes)),
			},
		}
		return { sha256 }
	}
	const key = buildPackageWasmR2Key(sha256)
	const bucket = yield* Effect.try({
		try: () => getPackageWasmBucket(input.env),
		catch: (error) => error,
	})
	// Keys are immutable and content-addressed; keep the first write's
	// metadata (a `kody.wasm` source URL).
	if (!(yield* r2('package_wasm.head', () => bucket.head(key)))) {
		yield* r2('package_wasm.put', () =>
			bucket.put(key, input.bytes, { sha256 }),
		)
	}
	input.records[sha256] = {
		sha256,
		byteSize,
		imports,
		exports,
		storage: { kind: 'r2', key },
	}
	return { sha256 }
})

/**
 * Template copies keep R2 pointers as-is and replace inline bytes with a
 * pointer to the artifact value that already holds them.
 */
export function wasmModuleRecordsForTemplate(input: {
	records: WasmModuleRecords
	artifactKvKey: string
}): WasmModuleRecords {
	return Object.fromEntries(
		Object.entries(input.records).map(([sha256, record]) => [
			sha256,
			record.storage.kind === 'inline'
				? {
						...record,
						storage: { kind: 'artifact', kvKey: input.artifactKvKey },
					}
				: record,
		]),
	)
}

/**
 * Resolve every Wasm pointer an artifact references into bytes. Each record
 * is read once; R2 reads and artifact lookups run in parallel. The denylist
 * is enforced where modules run (`assertWorkerModulesWasmAllowed`), not here,
 * so a replacement publish and admin evidence can still read a blocked
 * version's artifact.
 */
export const hydrateWasmModuleRecords = Effect.fn(
	'package-wasm-modules.hydrateWasmModuleRecords',
)(function* (input: {
	env: Env
	records: WasmModuleRecords | undefined
	shas: Iterable<string>
	readArtifactRecords: (kvKey: string) => Promise<WasmModuleRecords | null>
}) {
	const wanted = [...new Set(input.shas)]
	const entries = yield* Effect.forEach(
		wanted,
		Effect.fnUntraced(function* (sha256) {
			const record = input.records?.[sha256]
			if (!record) {
				return yield* Effect.fail(
					new Error(`Package Wasm module ${sha256} has no wasmModules record.`),
				)
			}
			const bytes = yield* readWasmRecordBytes({ ...input, record })
			return [sha256, bytes] as const
		}),
		{ concurrency: 'unbounded' },
	)
	return new Map(entries)
})

const readWasmRecordBytes = Effect.fnUntraced(function* (input: {
	env: Env
	record: WasmModuleRecord
	readArtifactRecords: (kvKey: string) => Promise<WasmModuleRecords | null>
}): Effect.fn.Return<ArrayBuffer, unknown> {
	const { record } = input
	switch (record.storage.kind) {
		case 'inline': {
			const bytes = base64ToBytes(record.storage.base64)
			const buffer = bytes.buffer.slice(
				bytes.byteOffset,
				bytes.byteOffset + bytes.byteLength,
			) as ArrayBuffer
			yield* assertWasmSha256(buffer, record.sha256)
			return buffer
		}
		case 'r2':
			return yield* readPackageWasmObject({
				env: input.env,
				key: record.storage.key,
				sha256: record.sha256,
			})
		case 'artifact': {
			const artifactKvKey = record.storage.kvKey
			const artifactRecord = (yield* kv('bundle_artifacts.wasm_records', () =>
				input.readArtifactRecords(artifactKvKey),
			))?.[record.sha256]
			if (!artifactRecord || artifactRecord.storage.kind === 'artifact') {
				return yield* Effect.fail(
					new Error(
						`Package Wasm module ${record.sha256} is missing from its artifact.`,
					),
				)
			}
			return yield* readWasmRecordBytes({ ...input, record: artifactRecord })
		}
	}
})
