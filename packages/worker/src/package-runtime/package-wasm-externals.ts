import * as Duration from 'effect/Duration'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { outbound, r2 } from '@kody-internal/shared/effect/outbound.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import { loadPackageWasmDeniedSha256s } from './package-wasm-denylist.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	formatWasmExport,
	formatWasmImport,
	hasWasmBinaryHeader,
	readWasmBinaryInfo,
} from '@kody-internal/shared/wasm-binary.ts'
import { assertPublicHttpsUrl } from '#worker/mcp/events/ssrf.ts'
import { normalizePackageWorkspacePath } from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import { packageWasmModuleMaxBytes } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	assertPackageWasmSha256Allowed,
	buildPackageWasmR2Key,
	getPackageWasmBucket,
	readPackageWasmObject,
} from './package-wasm-modules.ts'

export type PackageWasmExternal = {
	path: string
	url: string
	sha256: string
	target: 'server' | 'client' | 'both'
	source?: string
	build?: string
}

/** Declared `source` and `build` for one `.wasm` path. */
export type PackageWasmProvenance = { source?: string; build?: string }

/** Size and import/export labels for one binary, for review output. */
export type PackageWasmBinaryLabelInfo = {
	byteSize: number
	imports: Array<string>
	exports: Array<string>
}

export class PackageWasmExternalError extends Error {
	override name = 'PackageWasmExternalError'
}

export const packageWasmFetchTimeoutMs = 15_000
const packageWasmFetchMaxRedirects = 5

function readPackageWasmEntries(manifest: AuthoredPackageJson) {
	return Object.entries(manifest.kody.wasm ?? {}).map(([path, entry]) => ({
		...entry,
		path: normalizePackageWorkspacePath(path),
	}))
}

/** `kody.wasm` entries with a pinned URL: binaries fetched at publish. */
export function readPackageWasmExternals(
	manifest: AuthoredPackageJson,
): Array<PackageWasmExternal> {
	return readPackageWasmEntries(manifest).flatMap(
		({ url, sha256, ...entry }) =>
			url !== undefined && sha256 !== undefined
				? [{ ...entry, url, sha256 }]
				: [],
	)
}

/** Declared provenance by `.wasm` path, for URL and repo-file entries. */
export function readPackageWasmProvenance(
	manifest: AuthoredPackageJson,
): Map<string, PackageWasmProvenance> {
	return new Map(
		readPackageWasmEntries(manifest).map((entry) => [
			entry.path,
			{ source: entry.source, build: entry.build },
		]),
	)
}

/**
 * `kody.wasm` entries without a URL only describe a repo file, so the path
 * must be one.
 */
export function findPackageWasmProvenanceProblems(input: {
	manifest: AuthoredPackageJson
	sourceFiles: Record<string, string>
}): Array<string> {
	const sourcePaths = new Set(
		Object.keys(input.sourceFiles).map(normalizePackageWorkspacePath),
	)
	return readPackageWasmEntries(input.manifest).flatMap((entry) =>
		entry.url === undefined && !sourcePaths.has(entry.path)
			? [
					`kody.wasm "${entry.path}" has no url and is not a file in the package; add the file or a url and sha256.`,
				]
			: [],
	)
}

/** Import and export labels; empty when the bytes do not parse. */
export function readPackageWasmBinaryLabelInfo(
	bytes: Uint8Array,
): PackageWasmBinaryLabelInfo {
	const info = Option.liftThrowable(readWasmBinaryInfo)(bytes)
	if (Option.isNone(info)) {
		return { byteSize: bytes.byteLength, imports: [], exports: [] }
	}
	return {
		byteSize: bytes.byteLength,
		imports: info.value.imports.map(formatWasmImport),
		exports: info.value.exports.map(formatWasmExport),
	}
}

/**
 * One review line per binary: size, hash, where it comes from, what it
 * imports (its reach outside itself), what it exports, and provenance.
 */
export function formatPackageWasmLabel(input: {
	path: string
	sha256: string
	origin: string
	info: PackageWasmBinaryLabelInfo
	provenance: PackageWasmProvenance | undefined
}) {
	const list = (values: Array<string>) =>
		values.length > 0 ? values.join(', ') : 'none'
	const { source, build } = input.provenance ?? {}
	const provenance =
		source || build
			? [source && `source ${source}`, build && `build ${build}`]
					.filter(Boolean)
					.join('; ')
			: 'no provenance declared'
	return `WebAssembly ${input.path}: ${input.info.byteSize} bytes, sha256 ${input.sha256}, ${input.origin}. Imports: ${list(input.info.imports)}. Exports: ${list(input.info.exports)}. Provenance: ${provenance}.`
}

/**
 * Publish-time problems with `kody.wasm` that need no network: a path that
 * is also a repo file (which bytes would win is ambiguous).
 */
export function findPackageWasmExternalProblems(input: {
	externals: ReadonlyArray<PackageWasmExternal>
	sourceFiles: Record<string, string>
}): Array<string> {
	const sourcePaths = new Set(
		Object.keys(input.sourceFiles).map(normalizePackageWorkspacePath),
	)
	return input.externals.flatMap((external) => {
		if (sourcePaths.has(external.path)) {
			return [
				`kody.wasm "${external.path}" is also a file in the package; remove the file or the kody.wasm entry.`,
			]
		}
		return []
	})
}

/**
 * Makes every external's bytes exist as a content-addressed `PACKAGE_WASM`
 * object. An object already stored under the pinned hash is reused without a
 * fetch; otherwise the bytes are fetched, verified against the pin in memory,
 * and written once (R2 checks the hash again on put).
 */
export const storePackageWasmExternals = Effect.fn('storePackageWasmExternals')(
	function* (input: {
		env: Env
		externals: ReadonlyArray<PackageWasmExternal>
	}): Effect.fn.Return<Map<string, PackageWasmBinaryLabelInfo>, unknown> {
		const bucket = yield* Effect.try({
			try: () => getPackageWasmBucket(input.env),
			catch: toEffectError,
		})
		const binaries = new Map<string, PackageWasmBinaryLabelInfo>()
		const denied =
			input.externals.length > 0
				? yield* loadPackageWasmDeniedSha256s(input.env)
				: new Set<string>()
		for (const external of input.externals) {
			yield* Effect.try({
				try: () => assertPackageWasmSha256Allowed(external.sha256, denied),
				catch: (error) =>
					new PackageWasmExternalError(
						`kody.wasm "${external.path}": ${getErrorMessage(error)}`,
					),
			})
			const key = buildPackageWasmR2Key(external.sha256)
			if (binaries.has(external.sha256)) continue
			const existing = yield* r2('package_wasm.get', () => bucket.get(key))
			if (existing) {
				const existingBytes = yield* r2('package_wasm.array_buffer', () =>
					existing.arrayBuffer(),
				)
				binaries.set(
					external.sha256,
					readPackageWasmBinaryLabelInfo(new Uint8Array(existingBytes)),
				)
				continue
			}
			const bytes = yield* fetchPackageWasmExternal(external)
			yield* r2('package_wasm.put', () =>
				bucket.put(key, bytes, {
					sha256: external.sha256,
					customMetadata: { sourceUrl: external.url },
				}),
			)
			binaries.set(external.sha256, readPackageWasmBinaryLabelInfo(bytes))
		}
		return binaries
	},
)

const loadedExternalFiles = new WeakMap<
	object,
	Map<string, Effect.Effect<string, unknown>>
>()

export const loadPackageWasmExternalFiles = Effect.fn(
	'loadPackageWasmExternalFiles',
)(function* (input: {
	env: Env
	externals: ReadonlyArray<PackageWasmExternal>
	scope: object
	side?: 'server' | 'client'
}): Effect.fn.Return<Record<string, string>, unknown> {
	const skippedTarget = input.side === 'client' ? 'server' : 'client'
	let loaded = loadedExternalFiles.get(input.scope)
	if (!loaded) {
		loaded = new Map()
		loadedExternalFiles.set(input.scope, loaded)
	}
	const scopeLoaded = loaded
	const files: Record<string, string> = {}
	for (const external of input.externals) {
		if (external.target === skippedTarget) continue
		const existing = scopeLoaded.get(external.sha256)
		const content =
			existing != null
				? existing
				: yield* Effect.cached(
						readPackageWasmObject({
							env: input.env,
							key: buildPackageWasmR2Key(external.sha256),
							sha256: external.sha256,
						}).pipe(
							Effect.map((bytes) =>
								bytesToSnapshotString(new Uint8Array(bytes), external.path),
							),
							Effect.tapCause(() =>
								Effect.sync(() => scopeLoaded.delete(external.sha256)),
							),
						),
					)
		if (existing == null) scopeLoaded.set(external.sha256, content)
		files[external.path] = yield* content
	}
	return files
})

const cancelResponseBody = (response: Response) =>
	outbound(
		'package_wasm.fetch_external_cancel',
		() => response.body?.cancel(),
		{ timeout: Duration.millis(packageWasmFetchTimeoutMs) },
	)

export const fetchPackageWasmExternal = Effect.fn('fetchPackageWasmExternal')(
	function* (input: {
		path: string
		url: string
		sha256: string
	}): Effect.fn.Return<Uint8Array, unknown> {
		const fail = (message: string) =>
			Effect.fail(
				new PackageWasmExternalError(`kody.wasm "${input.path}": ${message}`),
			)
		const validate = (value: () => string) =>
			Effect.try({
				try: () =>
					assertPublicHttpsUrl(
						value(),
						'url',
						(message) =>
							new PackageWasmExternalError(
								`kody.wasm "${input.path}" ${message}`,
							),
					),
				catch: toEffectError,
			})
		return yield* Effect.gen(function* () {
			let url = yield* validate(() => input.url)
			let response: Response
			for (let hop = 0; ; hop++) {
				const hopUrl = url
				response = yield* outbound(
					'package_wasm.fetch_external',
					(signal) =>
						fetch(hopUrl, {
							redirect: 'manual',
							signal,
							headers: { accept: 'application/wasm' },
						}),
					{ timeout: Duration.millis(packageWasmFetchTimeoutMs) },
				)
				if (response.status < 300 || response.status >= 400) break
				const location = response.headers.get('location')
				yield* cancelResponseBody(response)
				if (!location) {
					return yield* fail(`${url.href} redirected without a Location.`)
				}
				if (hop >= packageWasmFetchMaxRedirects) {
					return yield* fail(
						`${input.url} redirected more than ${packageWasmFetchMaxRedirects} times.`,
					)
				}
				url = yield* validate(() => new URL(location, hopUrl).href)
			}
			if (!response.ok) {
				yield* cancelResponseBody(response)
				return yield* fail(
					`fetching ${url.href} returned HTTP ${response.status}.`,
				)
			}
			const finalUrl = url
			const bytes = yield* readCappedBody(
				response,
				() =>
					new PackageWasmExternalError(
						`kody.wasm "${input.path}": ${finalUrl.href} is over the ${packageWasmModuleMaxBytes} byte limit per WebAssembly module.`,
					),
			)
			const actual = yield* sha256Hex(bytes)
			if (actual !== input.sha256) {
				return yield* fail(
					`${url.href} has sha256 ${actual}, not the pinned ${input.sha256}.`,
				)
			}
			if (!hasWasmBinaryHeader(bytes)) {
				return yield* fail(`${url.href} is not a WebAssembly binary.`)
			}
			return bytes
		}).pipe(
			Effect.timeoutOrElse({
				duration: Duration.millis(packageWasmFetchTimeoutMs),
				orElse: () =>
					fail(
						`fetching ${input.url} timed out after ${packageWasmFetchTimeoutMs / 1000} seconds.`,
					),
			}),
		)
	},
)

const readCappedBody = Effect.fnUntraced(function* (
	response: Response,
	overCapError: () => PackageWasmExternalError,
): Effect.fn.Return<Uint8Array, unknown> {
	const declared = Number(response.headers.get('content-length') ?? '0')
	if (declared > packageWasmModuleMaxBytes) {
		yield* cancelResponseBody(response)
		return yield* Effect.fail(overCapError())
	}
	const chunks: Array<Uint8Array> = []
	let total = 0
	const reader = response.body?.getReader()
	while (reader) {
		const { done, value } = yield* outbound(
			'package_wasm.fetch_external_read',
			() => reader.read(),
			{ timeout: Duration.millis(packageWasmFetchTimeoutMs) },
		)
		if (done) break
		total += value.byteLength
		if (total > packageWasmModuleMaxBytes) {
			yield* outbound(
				'package_wasm.fetch_external_cancel',
				() => reader.cancel(),
				{ timeout: Duration.millis(packageWasmFetchTimeoutMs) },
			)
			return yield* Effect.fail(overCapError())
		}
		chunks.push(value)
	}
	const bytes = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return bytes
})
