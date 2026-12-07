import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { kvValueMaxBytes } from '#worker/chunked-kv.ts'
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
export const credentialScanCacheVersion = 23 as const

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
	read(): Promise<CredentialScanCacheEntries>
	write(entries: CredentialScanCacheEntries): Promise<void>
}

function isCacheEntries(value: unknown): value is CredentialScanCacheEntries {
	return value != null && typeof value === 'object' && !Array.isArray(value)
}

/** The cache of one owner's package, in the KV the publish checks stage in. */
export async function kvCredentialScanCacheStore(input: {
	kv: KVNamespace
	userId: string
	packageName: string
}): Promise<CredentialScanCacheStore> {
	const key = `${credentialScanCacheKeyPrefix}v${credentialScanCacheVersion}:${input.userId}:${await sha256Hex(input.packageName)}`
	return {
		async read() {
			try {
				const stored = await input.kv.get(key, 'json')
				return isCacheEntries(stored) ? stored : {}
			} catch (error) {
				// A cache that cannot be read is an empty cache: scan everything.
				reportHandledError('credential_scan_cache.read', error)
				return {}
			}
		},
		async write(entries) {
			try {
				const serialized = JSON.stringify(entries)
				if (
					serialized.length > kvValueMaxBytes ||
					new TextEncoder().encode(serialized).byteLength > kvValueMaxBytes
				)
					return
				await input.kv.put(key, serialized, {
					expirationTtl: credentialScanCacheTtlSeconds,
				})
			} catch (error) {
				// Best effort: the next scan walks the modules again.
				reportHandledError('credential_scan_cache.write', error)
			}
		},
	}
}

/** Scans the modules of each request and answers one result per module. */
export type CredentialTreeModuleScanner = {
	plan(): Promise<CredentialTreeScanPlan>
	/** For each request, one result per `visit` module, in `visit` order. */
	modules(
		requests: ReadonlyArray<CredentialTreeChunkRequest>,
	): Promise<Array<Array<CredentialTreeChunk>>>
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
}): CredentialTreeScanner & { save(): Promise<void> } {
	const { sourceFiles, scanner, store } = input
	let stored: Promise<CredentialScanCacheEntries> | null = null
	const used: CredentialScanCacheEntries = {}
	let asked = false
	let requested = 0
	let answered = 0
	const hashes = new Map<string, Promise<string>>()
	const hash = (value: string) => {
		const known = hashes.get(value)
		if (known) return known
		const computed = sha256Hex(value)
		hashes.set(value, computed)
		return computed
	}
	const sourceHashes = new Map<string, Promise<string>>()
	const sourceHash = (path: string) => {
		const known = sourceHashes.get(path)
		if (known) return known
		const computed = sha256Hex(sourceFiles[path] ?? '')
		sourceHashes.set(path, computed)
		return computed
	}

	async function moduleCacheKeys(request: CredentialTreeChunkRequest) {
		const manifest = request.manifest ?? sourceFiles['package.json'] ?? ''
		const listed = new Set(request.modulePaths)
		const server = new Set(request.serverPaths)
		const [manifestHash, treeHash] = await Promise.all([
			hash(manifest),
			hash(JSON.stringify([request.modulePaths, request.serverPaths])),
		])
		return await Promise.all(
			request.visit.map(async (module) =>
				sha256Hex(
					JSON.stringify([
						request.view,
						request.fetchBodies,
						module.path,
						await sourceHash(module.path),
						module.astNodes,
						module.constants,
						listed.has(module.path),
						server.has(module.path),
						manifestHash,
						treeHash,
					]),
				),
			),
		)
	}

	return {
		plan: () => scanner.plan(),
		async chunks(requests) {
			requested += 1
			stored ??= store.read()
			const entries = await stored
			const keys = await Promise.all(requests.map(moduleCacheKeys))
			const missing = requests.map((request, requestIndex) => ({
				...request,
				visit: request.visit.filter(
					(_module, index) => entries[keys[requestIndex]![index]!] == null,
				),
			}))
			const toScan = missing.filter((request) => request.visit.length > 0)
			asked = true
			const scanned = await scanner.modules(toScan)
			answered += 1
			const scannedByRequest = new Map(
				toScan.map((request, index) => [request, scanned[index]!]),
			)
			const parts: Array<CredentialTreeChunk> = []
			requests.forEach((request, requestIndex) => {
				const fresh = [...(scannedByRequest.get(missing[requestIndex]!) ?? [])]
				request.visit.forEach((_module, index) => {
					const key = keys[requestIndex]![index]!
					let part = entries[key]
					if (part == null) {
						part = fresh.shift()
						if (part == null) {
							throw new Error(
								'Credential scan did not answer every module asked for.',
							)
						}
					}
					used[key] = part
					parts.push(part)
				})
			})
			return parts
		},
		async save() {
			if (!asked) return
			// A check that failed part way never reached every module it holds:
			// keep what was stored for the retry. A check that finished writes
			// only what it used, which drops modules that changed or left.
			// Written even when every module was held, so a package that keeps
			// publishing keeps its entries past the TTL.
			const finished = requested === answered
			await store.write(
				finished ? used : { ...(await (stored ?? {})), ...used },
			)
		},
	}
}
