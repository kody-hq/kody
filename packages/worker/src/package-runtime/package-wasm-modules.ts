import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'

/** Inline Wasm bytes ride in the artifact KV value up to this size. */
export const packageWasmInlineModuleMaxBytes = 4 * 1024 * 1024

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
}

export type WasmModuleRecords = Record<string, WasmModuleRecord>

/** Serialized artifact module entry: a pointer into `wasmModules`. */
export type SerializedWasmModuleRef = { sha256: string }

export class PackageWasmWriterDisabledError extends Error {
	constructor(modulePath: string) {
		super(
			`Wasm module "${modulePath}" cannot be published: package Wasm modules are not enabled.`,
		)
		this.name = 'PackageWasmWriterDisabledError'
	}
}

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
export async function readPackageWasmObject(input: {
	env: Env
	key: string
	sha256: string
}) {
	const object = await getPackageWasmBucket(input.env).get(input.key)
	if (!object) {
		throw new Error(`Package Wasm object "${input.key}" is missing.`)
	}
	const bytes = await object.arrayBuffer()
	await assertWasmSha256(bytes, input.sha256)
	return bytes
}

async function assertWasmSha256(bytes: ArrayBuffer, sha256: string) {
	const actual = await sha256Hex(bytes)
	if (actual !== sha256) {
		throw new Error(
			`Package Wasm module ${sha256} failed its integrity check (got ${actual}).`,
		)
	}
}

/**
 * Store one in-memory Wasm module: small modules inline as base64, larger
 * ones as content-addressed `PACKAGE_WASM` objects. The R2 object is written
 * before the pointer is returned, so a stored artifact never names bytes that
 * do not exist.
 */
export async function writeWasmModuleRecord(input: {
	env: Env
	bytes: ArrayBuffer
	records: WasmModuleRecords
}): Promise<SerializedWasmModuleRef> {
	const sha256 = await sha256Hex(input.bytes)
	if (input.records[sha256]) return { sha256 }
	const byteSize = input.bytes.byteLength
	if (byteSize <= packageWasmInlineModuleMaxBytes) {
		input.records[sha256] = {
			sha256,
			byteSize,
			storage: {
				kind: 'inline',
				base64: bytesToBase64(new Uint8Array(input.bytes)),
			},
		}
		return { sha256 }
	}
	const key = buildPackageWasmR2Key(sha256)
	await getPackageWasmBucket(input.env).put(key, input.bytes, { sha256 })
	input.records[sha256] = { sha256, byteSize, storage: { kind: 'r2', key } }
	return { sha256 }
}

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
 * is read once; R2 reads and artifact lookups run in parallel.
 */
export async function hydrateWasmModuleRecords(input: {
	env: Env
	records: WasmModuleRecords | undefined
	shas: Iterable<string>
	readArtifactRecords: (kvKey: string) => Promise<WasmModuleRecords | null>
}) {
	const wanted = [...new Set(input.shas)]
	const entries = await Promise.all(
		wanted.map(async (sha256) => {
			const record = input.records?.[sha256]
			if (!record) {
				throw new Error(
					`Package Wasm module ${sha256} has no wasmModules record.`,
				)
			}
			return [sha256, await readWasmRecordBytes({ ...input, record })] as const
		}),
	)
	return new Map(entries)
}

async function readWasmRecordBytes(input: {
	env: Env
	record: WasmModuleRecord
	readArtifactRecords: (kvKey: string) => Promise<WasmModuleRecords | null>
}): Promise<ArrayBuffer> {
	const { record } = input
	switch (record.storage.kind) {
		case 'inline': {
			const bytes = base64ToBytes(record.storage.base64)
			const buffer = bytes.buffer.slice(
				bytes.byteOffset,
				bytes.byteOffset + bytes.byteLength,
			) as ArrayBuffer
			await assertWasmSha256(buffer, record.sha256)
			return buffer
		}
		case 'r2':
			return await readPackageWasmObject({
				env: input.env,
				key: record.storage.key,
				sha256: record.sha256,
			})
		case 'artifact': {
			const artifactRecord = (
				await input.readArtifactRecords(record.storage.kvKey)
			)?.[record.sha256]
			if (!artifactRecord || artifactRecord.storage.kind === 'artifact') {
				throw new Error(
					`Package Wasm module ${record.sha256} is missing from its artifact.`,
				)
			}
			return await readWasmRecordBytes({ ...input, record: artifactRecord })
		}
	}
}
