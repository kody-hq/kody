import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { kv, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import * as Effect from 'effect/Effect'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type {
	CredentialTreeChunk,
	CredentialTreeChunkRequest,
	CredentialTreeScanPlan,
	CredentialTreeScanner,
} from './credential-pattern-check.ts'

/**
 * Version of everything a cached module result depends on besides its key:
 * the module walks of the credential scan and the shape of their results.
 * Raise it in the same change as any edit to what a walk finds or reports,
 * so no result an older scanner produced is ever reused.
 * `credential-scan-cache.node.test.ts` fails when the scanner sources change
 * without it.
 */
export const credentialScanCacheVersion = 5 as const

const credentialScanCacheKeyPrefix = 'credential-scan-cache:'
/** Entries are rewritten on every scan, so this only ages out idle packages. */
const credentialScanCacheTtlSeconds = 30 * 24 * 60 * 60

/** One module's part of a credential scan, by {@link moduleCacheKey}. */
export type CredentialScanCacheEntries = Record<string, CredentialTreeChunk>

/**
 * Where the cloud keeps the module results of one package's last scan. Only
 * the publish check reads and writes it, and only with results its own
 * isolates produced: nothing a publisher uploads ever lands here.
 */
export type CredentialScanCacheStore = {
	read(): Effect.Effect<CredentialScanCacheEntries, unknown>
	write(entries: CredentialScanCacheEntries): Effect.Effect<void, unknown>
}

function isCacheEntries(value: unknown): value is CredentialScanCacheEntries {
	return value != null && typeof value === 'object' && !Array.isArray(value)
}

/** The cache of one owner's package, in the KV the publish checks stage in. */
export const kvCredentialScanCacheStore = Effect.fn(
	'repo.kvCredentialScanCacheStore',
)(function* (input: {
	kv: KVNamespace
	userId: string
	packageName: string
}): Effect.fn.Return<CredentialScanCacheStore, unknown> {
	const nameHash = yield* legacy('shared.sha256Hex', () =>
		sha256Hex(input.packageName),
	)
	const key = `${credentialScanCacheKeyPrefix}v${credentialScanCacheVersion}:${input.userId}:${nameHash}`
	return {
		read: () =>
			kv('repo.credentialScanCache.read', () => input.kv.get(key, 'json')).pipe(
				Effect.mapError(outboundCause),
				Effect.map((stored) => (isCacheEntries(stored) ? stored : {})),
				Effect.catch((error) => {
					// A cache that cannot be read is an empty cache: scan everything.
					reportHandledError('credential_scan_cache.read', error)
					return Effect.succeed({} satisfies CredentialScanCacheEntries)
				}),
			),
		write: (entries) =>
			kv('repo.credentialScanCache.write', () =>
				input.kv.put(key, JSON.stringify(entries), {
					expirationTtl: credentialScanCacheTtlSeconds,
				}),
			).pipe(
				Effect.mapError(outboundCause),
				Effect.asVoid,
				Effect.catch((error) => {
					// Best effort: the next scan walks the modules again.
					reportHandledError('credential_scan_cache.write', error)
					return Effect.void
				}),
			),
	}
})

/** Scans the modules of each request and answers one result per module. */
export type CredentialTreeModuleScanner = {
	plan(): Effect.Effect<CredentialTreeScanPlan, unknown>
	/** For each request, one result per `visit` module, in `visit` order. */
	modules(
		requests: ReadonlyArray<CredentialTreeChunkRequest>,
	): Effect.Effect<Array<Array<CredentialTreeChunk>>, unknown>
}

/**
 * A scanner that walks only the modules whose result the store does not
 * hold. A module's result is reused when nothing its walk reads has changed:
 * its path and content, the constants resolved for it, whether a server
 * runtime root reaches it, the package.json it is scanned against, and which
 * modules the tree lists. It answers one part per module instead of one per
 * request, and `save` keeps the parts of this scan for the next one.
 */
export function cachedCredentialTreeScanner(input: {
	sourceFiles: Record<string, string>
	scanner: CredentialTreeModuleScanner
	store: CredentialScanCacheStore
}): CredentialTreeScanner & { save(): Effect.Effect<void, unknown> } {
	const { sourceFiles, scanner, store } = input
	let stored: CredentialScanCacheEntries | null = null
	const used: CredentialScanCacheEntries = {}
	let asked = false
	let requested = 0
	let answered = 0
	const hashes = new Map<string, string>()
	const hash = (value: string): Effect.Effect<string, unknown> =>
		Effect.gen(function* () {
			const known = hashes.get(value)
			if (known !== undefined) return known
			const computed = yield* legacy('shared.sha256Hex', () => sha256Hex(value))
			hashes.set(value, computed)
			return computed
		})
	const sourceHashes = new Map<string, string>()
	const sourceHash = (path: string): Effect.Effect<string, unknown> =>
		Effect.gen(function* () {
			const known = sourceHashes.get(path)
			if (known !== undefined) return known
			const computed = yield* legacy('shared.sha256Hex', () =>
				sha256Hex(sourceFiles[path] ?? ''),
			)
			sourceHashes.set(path, computed)
			return computed
		})

	const moduleCacheKeys = (request: CredentialTreeChunkRequest) =>
		Effect.gen(function* () {
			const manifest = request.manifest ?? sourceFiles['package.json'] ?? ''
			const listed = new Set(request.modulePaths)
			const server = new Set(request.serverPaths)
			const [manifestHash, treeHash] = yield* Effect.all(
				[
					hash(manifest),
					hash(JSON.stringify([request.modulePaths, request.serverPaths])),
				],
				{ concurrency: 'unbounded' },
			)
			return yield* Effect.forEach(
				request.visit,
				(module) =>
					Effect.gen(function* () {
						const contentHash = yield* sourceHash(module.path)
						return yield* legacy('shared.sha256Hex', () =>
							sha256Hex(
								JSON.stringify([
									request.view,
									request.fetchBodies,
									module.path,
									contentHash,
									module.astNodes,
									module.constants,
									listed.has(module.path),
									server.has(module.path),
									manifestHash,
									treeHash,
								]),
							),
						)
					}),
				{ concurrency: 'unbounded' },
			)
		})

	return {
		plan: () => scanner.plan(),
		chunks: (requests) =>
			Effect.gen(function* () {
				requested += 1
				if (stored === null) {
					stored = yield* store.read()
				}
				const entries = stored
				const keys = yield* Effect.forEach(requests, moduleCacheKeys, {
					concurrency: 'unbounded',
				})
				const missing = requests.map((request, requestIndex) => ({
					...request,
					visit: request.visit.filter(
						(_module, index) => entries[keys[requestIndex]![index]!] == null,
					),
				}))
				const toScan = missing.filter((request) => request.visit.length > 0)
				asked = true
				const scanned = yield* scanner.modules(toScan)
				answered += 1
				const scannedByRequest = new Map(
					toScan.map((request, index) => [request, scanned[index]!]),
				)
				const parts: Array<CredentialTreeChunk> = []
				for (const [requestIndex, request] of requests.entries()) {
					const fresh = [
						...(scannedByRequest.get(missing[requestIndex]!) ?? []),
					]
					for (const [index] of request.visit.entries()) {
						const key = keys[requestIndex]![index]!
						let part = entries[key]
						if (part == null) {
							part = fresh.shift()
							if (part == null) {
								return yield* Effect.fail(
									new Error(
										'Credential scan did not answer every module asked for.',
									),
								)
							}
						}
						used[key] = part
						parts.push(part)
					}
				}
				return parts
			}),
		save: () =>
			Effect.gen(function* () {
				if (!asked) return
				// A check that failed part way never reached every module it holds:
				// keep what was stored for the retry. A check that finished writes
				// only what it used, which drops modules that changed or left.
				// Written even when every module was held, so a package that keeps
				// publishing keeps its entries past the TTL.
				const finished = requested === answered
				yield* store.write(finished ? used : { ...stored, ...used })
			}),
	}
}
