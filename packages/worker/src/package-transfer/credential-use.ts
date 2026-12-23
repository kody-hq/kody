/**
 * Scans source-org credential use across a package's recorded import graph.
 * For match types, caller pools, and unknown results, see “Credentials the
 * packages use” in docs/contributing/package-transfer.md.
 */
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { UsableCredential } from '#worker/credentials/credential-candidates.ts'
import {
	savedCredentialNeeds,
	type SavedCredentialNeed,
} from '#worker/credentials/credential-needs.ts'
import { parseCredentialMappingIds } from '#worker/credentials/credential-mappings.ts'
import { resolveDeclaredCredentialNeed } from '#worker/credentials/resolve-declared-credential-need.ts'
import { createCredentialBundleScanner } from './credential-bundle-scan.ts'
import {
	callerScopesDeferredReason,
	readCredentialCallerScopes,
	type createCallerScopePass,
	type CallerScopePaging,
} from './credential-caller-scopes.ts'
import { readCredentialNeedsForScan } from './credential-needs-for-scan.ts'

/** Limits for bundle and closure reads and the scan time. */
export const packageTransferCredentialUseBudget = {
	concurrency: 8,
	maxReads: 3_000,
	budgetMs: 25_000,
	/**
	 * A page's first package is read to the end past `budgetMs`, up to this
	 * long and `maxReads`, so a package that exceeds the normal page budget
	 * can still be classified.
	 */
	leadBudgetMs: 90_000,
	/**
	 * Computing caller scopes on a cache miss, outside the page budget. Pages
	 * of one scan share the cached result.
	 */
	callerScopesBudgetMs: 60_000,
} as const

export const workflowCredentialUsePageSize = 8
export const applyCredentialDigestPageSize = 4
export const workflowCredentialUseBudget = {
	...packageTransferCredentialUseBudget,
	concurrency: 2,
	maxReads: 512,
	budgetMs: 8_000,
} as const

export { callerScopesDeferredReason }

/** A page stalled on caller scopes is transient: a retry recomputes them. */
export function isCallerScopesDeferral(reason: string | undefined) {
	return reason?.includes(callerScopesDeferredReason) ?? false
}

type PackageCredentialUseHow = 'mapping' | 'auto' | 'name' | 'literal'

type PackageCredentialUseEntry = {
	credential_id: string
	credential: string
	/** The imported package the use comes through; null for the package itself. */
	via: string | null
	how: PackageCredentialUseHow
	/** The need key or placeholder name. */
	ref: string
}

export type PackageCredentialUse = {
	package_id: string
	package: string
	status: 'resolved' | 'unknown'
	/** Why the use is unknown. Uses listed with it are still real. */
	unknown_reason?: string
	/** Unknown only because the scan budget ran out; a later page retries it. */
	deferred?: true
	/** Read from the scan cache rather than scanned. */
	cached?: true
	uses: Array<PackageCredentialUseEntry>
	/** Digest of every D1 input the result depends on (the cache key). */
	digest?: string
}

type CredentialUsePackage = {
	id: string
	name: string
	sourceId: string
}

type ArtifactRow = {
	source_id: string
	published_commit: string
	kv_key: string
	dependencies_json: string
	bundle_sha256: string | null
	updated_at: string | null
}

function artifactMetadataKey(
	row: Pick<ArtifactRow, 'source_id' | 'kv_key'> & { artifact_rowid: number },
) {
	return [row.source_id, row.kv_key, row.artifact_rowid]
}

type Dependency = {
	sourceId: string
	publishedCommit: string
	name: string
	packageId: string | null
}

type MappingRow = {
	package_id: string
	need_key: string
	target: string
	person_user_id: string
	enablement_id: string
	credential_ids_json: string
	grandfathered_json: string | null
}

function parseDependencies(json: string): Array<Dependency> | null {
	if (json.length > 128 * 1024) return null
	try {
		const parsed: unknown = JSON.parse(json || '[]')
		if (!Array.isArray(parsed) || parsed.length > 512) return null
		return parsed.flatMap((entry) => {
			if (!entry || typeof entry !== 'object') return []
			const record = entry as Record<string, unknown>
			const sourceId = record['sourceId']
			const publishedCommit = record['publishedCommit']
			if (typeof sourceId !== 'string' || typeof publishedCommit !== 'string')
				return []
			const name =
				typeof record['packageName'] === 'string'
					? record['packageName']
					: typeof record['kodyId'] === 'string'
						? record['kodyId']
						: sourceId
			const packageId = record['packageId']
			return [
				{
					sourceId,
					publishedCommit,
					name,
					packageId: typeof packageId === 'string' ? packageId : null,
				},
			]
		})
	} catch {
		return null
	}
}

function parseIds(json: string): Array<string> {
	try {
		const parsed: unknown = JSON.parse(json)
		return Array.isArray(parsed)
			? parsed.filter((id): id is string => typeof id === 'string')
			: []
	} catch {
		return []
	}
}

const metadataPageSize = 128

function metadataReader(db: D1Database, canRead: () => boolean) {
	return async function rows<T>(
		sql: string,
		binds: Array<string>,
		order: ReadonlyArray<string>,
		key: (row: T) => ReadonlyArray<string | number>,
	): Promise<Array<T>> {
		const rows: Array<T> = []
		let after: ReadonlyArray<string | number> = []
		const columns = order.join(', ')
		for (;;) {
			if (!canRead()) throw new CredentialScanMetadataDeadline()
			const seek = after.length
				? `AND (${columns}) > (${after.map(() => '?').join(', ')})`
				: ''
			const { results } = await db
				.prepare(`${sql} ${seek} ORDER BY ${columns} LIMIT ${metadataPageSize}`)
				.bind(...binds, ...after)
				.all<T>()
			rows.push(...results)
			const last = results.at(-1)
			if (!last || results.length < metadataPageSize) return rows
			after = key(last)
		}
	}
}

class CredentialScanMetadataDeadline extends Error {}

/**
 * Bump when the scanner's logic changes: every cached result keyed under the
 * old version stops matching.
 */
export const credentialUseScannerVersion = 19
const credentialUseCacheTtlSeconds = 86_400

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(text),
	)
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

async function readCredentialUseOwnerMetadata(
	ownerId: string,
	rows: ReturnType<typeof metadataReader>,
) {
	// Keys bound to each package take part in its auto-resolve and shadow
	// an org secret of the same name, as in a run.
	const packageKeyRows = await rows<{
		id: string
		name: string
		kind: string
		provider: string | null
		allowed_hosts: string
		package_id: string
		expires_at: string | null
		bucket_expires_at: string | null
	}>(
		`SELECT e.id, e.name, e.kind, e.provider, e.allowed_hosts,
				b.binding_key AS package_id, e.expires_at, b.expires_at AS bucket_expires_at
			 FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE b.user_id = ?1 AND b.scope = 'package'
			   AND e.deleted_at IS NULL AND b.deleted_at IS NULL
			   AND e.id IS NOT NULL
			   AND e.encrypted_value IS NOT NULL AND e.encrypted_value != ''`,
		[ownerId],
		['b.binding_key', 'e.name', 'e.id'],
		(row) => [row.package_id, row.name, row.id],
	)
	// Permanent: snapshot closure reconstruction follows current imports,
	// including transitive imports absent from recorded bundle metadata.
	const publishedSources = await rows<{
		id: string
		name: string
		source_id: string
		published_commit: string | null
		serving_commit: string | null
		held_commit: string | null
	}>(
		`SELECT p.id, p.name, p.source_id, s.published_commit,
					s.serving_commit, s.held_commit
			 FROM saved_packages p
			 LEFT JOIN entity_sources s ON s.id = p.source_id AND s.user_id = p.user_id
			   AND s.deleted_at IS NULL
			 WHERE p.user_id = ?1 AND p.deleted_at IS NULL`,
		[ownerId],
		['p.name'],
		(row) => [row.name],
	)
	const redirects = await rows<{ name: string; package_id: string }>(
		`WITH active_orgs AS (
					SELECT id, slug FROM orgs WHERE deleted_at IS NULL AND suspended_at IS NULL
				), claimed_handles AS (
					SELECT h.handle, h.org_id FROM handles h JOIN active_orgs o ON o.id = h.org_id
				), owner_names AS (
					SELECT handle, org_id FROM claimed_handles
					UNION ALL
					SELECT slug, id FROM active_orgs
					WHERE slug NOT IN (SELECT handle FROM claimed_handles)
				)
				SELECT '@' || n.handle || '/' || r.old_slug AS name, r.package_id
				FROM saved_packages p
				JOIN package_owner_redirects r ON r.package_id = p.id
				JOIN owner_names n ON n.org_id = r.old_owner_id
				WHERE p.user_id = ?1 AND p.deleted_at IS NULL AND r.old_owner_id != ?1`,
		[ownerId],
		["'@' || n.handle || '/' || r.old_slug", 'r.package_id'],
		(row) => [row.name, row.package_id],
	)
	return {
		packageKeyRows,
		publishedSourcesDigest: await sha256Hex(
			JSON.stringify([publishedSources, redirects]),
		),
		packageIdByName: new Map(publishedSources.map((pkg) => [pkg.name, pkg.id])),
		packageIdBySource: new Map(
			publishedSources.map((pkg) => [pkg.source_id, pkg.id]),
		),
		redirectedPackageIdByName: new Map(
			redirects.map((redirect) => [redirect.name, redirect.package_id]),
		),
	}
}

function ownerMetadataDigest(
	metadata: Awaited<ReturnType<typeof readCredentialUseOwnerMetadata>>,
) {
	return sha256Hex(
		JSON.stringify([metadata.publishedSourcesDigest, metadata.packageKeyRows]),
	)
}

export function createCredentialUseOwnerMetadataReader(
	db: D1Database,
	ownerId: string,
) {
	let metadata: ReturnType<typeof readCredentialUseOwnerMetadata> | undefined
	let digest: Promise<string> | undefined
	return {
		read(rows: ReturnType<typeof metadataReader>) {
			return (metadata ??= readCredentialUseOwnerMetadata(ownerId, rows).then(
				async (value) => {
					digest = ownerMetadataDigest(value)
					await digest
					return value
				},
			))
		},
		snapshotDigest: () => digest,
		async currentDigest() {
			return ownerMetadataDigest(
				await readCredentialUseOwnerMetadata(
					ownerId,
					metadataReader(db, () => true),
				),
			)
		},
	}
}

/** Scan source-org credential use; report unfinished packages as unknown. */
export async function scanPackagesCredentialUse(
	input: Parameters<typeof scanPackagesCredentialUseWithinBudget>[0],
): Promise<Array<PackageCredentialUse>> {
	try {
		return await scanPackagesCredentialUseWithinBudget(input)
	} catch (error) {
		if (!(error instanceof CredentialScanMetadataDeadline)) throw error
		return input.packages.map((pkg) => ({
			package_id: pkg.id,
			package: pkg.name,
			status: 'unknown',
			unknown_reason: 'credential metadata not read (scan budget)',
			deferred: true,
			uses: [],
		}))
	}
}

async function scanPackagesCredentialUseWithinBudget(input: {
	env: Env
	ownerId: string
	packages: ReadonlyArray<CredentialUsePackage>
	credentials: ReadonlyArray<UsableCredential>
	excludedAppPackageIds?: ReadonlySet<string>
	budget?: {
		concurrency: number
		maxReads: number
		budgetMs: number
		leadBudgetMs?: number
		callerScopesBudgetMs?: number
	}
	nowMs?: () => number
	/** Only compute each package's input digest from D1; read no bundles. */
	digestsOnly?: boolean
	callerScopePackageIds?: ReadonlyArray<string>
	callerScopePaging?: CallerScopePaging
	callerScopePass?: ReturnType<typeof createCallerScopePass>
	readOwnerMetadata?: ReturnType<
		typeof createCredentialUseOwnerMetadataReader
	>['read']
}): Promise<Array<PackageCredentialUse>> {
	const budget = input.budget ?? packageTransferCredentialUseBudget
	const nowMs = input.nowMs ?? Date.now
	const startedAt = nowMs()
	const leadBudgetMs = Math.max(
		budget.budgetMs,
		budget.leadBudgetMs ?? budget.budgetMs,
	)
	const rows = metadataReader(
		input.env.APP_DB,
		() => input.digestsOnly || nowMs() - startedAt < leadBudgetMs,
	)
	const kv = (input.env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	// Results only (ids, names, refs), never values, keyed by a digest of
	// every D1 input the scan reads, so apply can trust a dry run's pages.
	const cache = (input.env as Env & { CREDENTIAL_USE_CACHE_KV?: KVNamespace })
		.CREDENTIAL_USE_CACHE_KV
	if (input.packages.length === 0) return []
	const sourceIdsJson = JSON.stringify(input.packages.map((p) => p.sourceId))
	const packageIdsJson = JSON.stringify(input.packages.map((p) => p.id))
	const sources = await rows<{
		id: string
		published_commit: string | null
		serving_commit: string | null
		updated_at: string | null
	}>(
		`SELECT id, published_commit, serving_commit, updated_at FROM entity_sources
			 WHERE user_id = ?1 AND entity_kind = 'package'
			   AND id IN (SELECT value FROM json_each(?2))`,
		[input.ownerId, sourceIdsJson],
		['id'],
		(row) => [row.id],
	)
	const artifacts = await rows<ArtifactRow & { artifact_rowid: number }>(
		`SELECT a.source_id, a.published_commit, a.kv_key, a.dependencies_json,
			   a.bundle_sha256, a.updated_at, a.rowid AS artifact_rowid
			 FROM json_each(?2) wanted
			 CROSS JOIN published_bundle_artifacts a
			 JOIN entity_sources s ON s.id = a.source_id AND s.user_id = a.user_id
			 WHERE a.user_id = ?1
			   AND a.source_id = wanted.value
			   AND (s.serving_commit IS NULL OR a.published_commit = s.serving_commit)`,
		[input.ownerId, sourceIdsJson],
		['a.source_id', 'a.kv_key', 'a.rowid'],
		artifactMetadataKey,
	)
	const mappingOrder = [
		'package_id',
		'need_key',
		'target',
		'person_user_id',
		'enablement_id',
	] as const
	const mappings = await rows<MappingRow>(
		`SELECT package_id, need_key, target, person_user_id, enablement_id, credential_ids_json, grandfathered_json
			 FROM credential_mappings
			 WHERE org_id = ?1 AND package_id IN (SELECT value FROM json_each(?2))`,
		[input.ownerId, packageIdsJson],
		mappingOrder,
		(row) => mappingOrder.map((column) => row[column]),
	)
	const mappingsByPackage = new Map<string, Array<MappingRow>>()
	for (const row of mappings) {
		const own = mappingsByPackage.get(row.package_id) ?? []
		own.push(row)
		mappingsByPackage.set(row.package_id, own)
	}
	const {
		packageKeyRows,
		publishedSourcesDigest,
		packageIdByName,
		packageIdBySource,
		redirectedPackageIdByName,
	} = await (input.readOwnerMetadata?.(rows) ??
		readCredentialUseOwnerMetadata(input.ownerId, rows))
	// Needs are read at the commit runtime serves (`servingCommitForSource`).
	const servingCommit = new Map(
		sources.map((row) => [row.id, row.serving_commit ?? row.published_commit]),
	)
	const nowIso = new Date(nowMs()).toISOString()
	const packageKeys = new Map<string, Array<UsableCredential>>()
	for (const row of packageKeyRows) {
		const list = packageKeys.get(row.package_id) ?? []
		const expiresAt = [row.expires_at, row.bucket_expires_at]
			.filter((value): value is string => Boolean(value))
			.toSorted()[0]
		list.push({
			id: row.id,
			name: row.name,
			kind: row.kind as UsableCredential['kind'],
			provider: row.provider,
			hosts: parseIds(row.allowed_hosts),
			scope: 'org',
			packageId: row.package_id,
			expired: expiresAt !== undefined && expiresAt <= nowIso,
		})
		packageKeys.set(row.package_id, list)
	}
	const artifactsBySource = new Map<string, Array<ArtifactRow>>()
	for (const row of artifacts) {
		const list = artifactsBySource.get(row.source_id) ?? []
		list.push(row)
		artifactsBySource.set(row.source_id, list)
	}

	// Every dependency's serving bundles, read once however many import it.
	const dependencyKeys = new Map<string, Dependency>()
	const dependenciesBySource = new Map<string, Array<Dependency> | null>()
	for (const pkg of input.packages) {
		const list: Array<Dependency> = []
		let unreadable = false
		for (const artifact of artifactsBySource.get(pkg.sourceId) ?? []) {
			const parsed = parseDependencies(artifact.dependencies_json)
			if (!parsed) {
				unreadable = true
				continue
			}
			list.push(...parsed)
		}
		dependenciesBySource.set(pkg.sourceId, unreadable ? null : list)
		for (const dependency of list) {
			dependencyKeys.set(
				`${dependency.sourceId}\u0000${dependency.publishedCommit}`,
				dependency,
			)
		}
	}
	// Retention drops artifact rows of commits a dependency no longer
	// publishes or serves, while importers still pin them. Static imports are
	// bundled into the importer, so its own bundle covers that code; dynamic
	// imports load the dependency's serving commit, which stands in here.
	const leadSourceId = input.packages[0]?.sourceId
	const leadDependencySourceIds = new Set(
		(leadSourceId ? (dependenciesBySource.get(leadSourceId) ?? []) : []).map(
			(dependency) => dependency.sourceId,
		),
	)
	const laterDependencySourceIds = new Set<string>()
	for (const dependency of dependencyKeys.values()) {
		if (input.digestsOnly) {
			leadDependencySourceIds.add(dependency.sourceId)
			continue
		}
		if (!leadDependencySourceIds.has(dependency.sourceId)) {
			laterDependencySourceIds.add(dependency.sourceId)
		}
	}
	const laterRows = metadataReader(
		input.env.APP_DB,
		() => input.digestsOnly || nowMs() - startedAt < budget.budgetMs,
	)
	const dependencyServing = new Map<string, string>()
	const loadedDependencySourceIds = new Set<string>()
	const loadDependencySources = async (
		ids: ReadonlyArray<string>,
		reader: typeof rows,
	) => {
		for (const sourceIds of chunkArray(ids, metadataPageSize)) {
			const dependencySources = await reader<{
				id: string
				published_commit: string | null
				serving_commit: string | null
			}>(
				`SELECT id, published_commit, serving_commit FROM entity_sources
				 WHERE id IN (SELECT value FROM json_each(?1))`,
				[JSON.stringify(sourceIds)],
				['id'],
				(row) => [row.id],
			)
			for (const row of dependencySources) {
				const commit = row.serving_commit ?? row.published_commit
				if (commit !== null) dependencyServing.set(row.id, commit)
			}
			for (const id of sourceIds) loadedDependencySourceIds.add(id)
		}
	}
	let dependencyMetadataExhausted = false
	await loadDependencySources([...leadDependencySourceIds], rows)
	if (laterDependencySourceIds.size > 0) {
		try {
			await loadDependencySources([...laterDependencySourceIds], laterRows)
		} catch (error) {
			if (!(error instanceof CredentialScanMetadataDeadline)) throw error
			dependencyMetadataExhausted = true
		}
	}
	const leadCommitsBySource = new Map<string, Set<string>>()
	const laterCommitsBySource = new Map<string, Set<string>>()
	for (const { sourceId, publishedCommit } of dependencyKeys.values()) {
		if (!loadedDependencySourceIds.has(sourceId)) continue
		const target = leadDependencySourceIds.has(sourceId)
			? leadCommitsBySource
			: laterCommitsBySource
		const commits = target.get(sourceId) ?? new Set<string>()
		commits.add(publishedCommit)
		const serving = dependencyServing.get(sourceId)
		if (serving !== undefined) commits.add(serving)
		target.set(sourceId, commits)
	}
	type DependencyArtifact = Omit<ArtifactRow, 'dependencies_json'> & {
		artifact_kind: string
		artifact_rowid: number
	}
	const dependencyArtifacts: Array<DependencyArtifact> = []
	const loadedDependencyArtifactSourceIds = new Set<string>()
	const loadDependencyArtifacts = async (
		entries: ReadonlyArray<[string, Set<string>]>,
		reader: typeof rows,
	) => {
		for (const sources of chunkArray(entries, metadataPageSize)) {
			dependencyArtifacts.push(
				...(await reader<DependencyArtifact>(
					`SELECT a.source_id, a.published_commit, a.kv_key,
					   a.artifact_kind, a.bundle_sha256, a.updated_at, a.rowid AS artifact_rowid
					 FROM json_each(?1) wanted
					 CROSS JOIN published_bundle_artifacts a
					 WHERE a.source_id = json_extract(wanted.value, '$[0]')
					   AND a.published_commit IN (SELECT value FROM json_each(wanted.value, '$[1]'))
					   AND a.artifact_kind IN ('importable-module', 'module')`,
					[JSON.stringify(sources.map(([id, commits]) => [id, [...commits]]))],
					['a.source_id', 'a.kv_key', 'a.rowid'],
					artifactMetadataKey,
				)),
			)
			for (const [id] of sources) loadedDependencyArtifactSourceIds.add(id)
		}
	}
	await loadDependencyArtifacts([...leadCommitsBySource], rows)
	if (!dependencyMetadataExhausted && laterCommitsBySource.size > 0) {
		try {
			await loadDependencyArtifacts([...laterCommitsBySource], laterRows)
		} catch (error) {
			if (!(error instanceof CredentialScanMetadataDeadline)) throw error
			dependencyMetadataExhausted = true
		}
	}
	// Exports publish an importable-module artifact next to their module one;
	// older publishes only have the module artifact, so it stands in there.
	const importable = new Set(
		dependencyArtifacts
			.filter((row) => row.artifact_kind === 'importable-module')
			.map((row) => `${row.source_id}\u0000${row.published_commit}`),
	)
	const artifactsByDependency = new Map<string, Array<DependencyArtifact>>()
	for (const row of dependencyArtifacts) {
		const key = `${row.source_id}\u0000${row.published_commit}`
		if (row.artifact_kind !== 'importable-module' && importable.has(key))
			continue
		const list = artifactsByDependency.get(key) ?? []
		list.push(row)
		artifactsByDependency.set(key, list)
	}
	const artifactsForDependency = ({
		sourceId,
		publishedCommit,
	}: Dependency) => {
		const serving = dependencyServing.get(sourceId)
		return (
			artifactsByDependency.get(`${sourceId}\u0000${publishedCommit}`) ??
			(serving === undefined
				? undefined
				: artifactsByDependency.get(`${sourceId}\u0000${serving}`))
		)
	}

	const byName = new Map<string, Array<UsableCredential>>()
	for (const credential of input.credentials) {
		const list = byName.get(credential.name) ?? []
		list.push(credential)
		byName.set(credential.name, list)
	}
	const readBundle = createCredentialBundleScanner({
		placeholderNames: new Set([
			...byName.keys(),
			...packageKeyRows.map((row) => row.name),
		]),
		literalNames: [...byName.keys()],
	})

	// Reads, bounded: each bundle and closure at most once. The first
	// package (a page's cursor) runs to the end on its own, longer bound, so
	// a package too large for a page still moves the cursor past it.
	let reads = 0
	let leadReads = 0
	const leadId = input.packages[0]?.id
	// Only a full lead allowance (the apply workflow's) or the read cap rules
	// a package too large; a shorter one defers it like any other package.
	const leadIsFinal =
		leadBudgetMs >= packageTransferCredentialUseBudget.leadBudgetMs
	// Caller scopes have their own budget; time spent on them is not the page's.
	let callerScopesMs = 0
	const overBudget = (lead: boolean) => {
		const elapsed = nowMs() - startedAt - callerScopesMs
		return lead
			? leadReads >= budget.maxReads || elapsed >= leadBudgetMs
			: reads >= budget.maxReads || elapsed >= budget.budgetMs
	}
	const countRead = (lead: boolean) => {
		reads += 1
		if (lead) leadReads += 1
	}
	type CodeNames = Awaited<ReturnType<typeof readBundle>>
	const codeNames = new Map<string, CodeNames | 'skipped'>()
	const inFlightCodeReads = new Map<string, Promise<CodeNames | 'skipped'>>()
	const readCode = async (kvKey: string, lead: boolean) => {
		const known = codeNames.get(kvKey)
		if (known && known !== 'skipped') return known
		if (!kv) return 'unbound' as const
		const pending = inFlightCodeReads.get(kvKey)
		if (pending) return pending
		if (overBudget(lead)) {
			codeNames.set(kvKey, 'skipped')
			return 'skipped' as const
		}
		countRead(lead)
		const task = (async (): Promise<CodeNames | 'skipped'> => {
			try {
				const result = await withDeadline(
					{ label: 'bundle_artifacts.get', timeoutMs: outboundTimeoutMs.kv },
					(signal) => readBundle(kv, kvKey, signal),
				)
				codeNames.set(kvKey, result)
				return result
			} catch (error) {
				reportHandledError('package-transfer-credential-use-bundle', error)
				codeNames.set(kvKey, 'skipped')
				return 'skipped' as const
			} finally {
				inFlightCodeReads.delete(kvKey)
			}
		})()
		inFlightCodeReads.set(kvKey, task)
		return task
	}

	// A bundle or needs closure rewritten in place moves these stamps.
	const sourceStamp = new Map(sources.map((row) => [row.id, row.updated_at]))
	const credentialsDigest = input.credentials
		.map((c) => [c.id, c.name, c.kind, c.provider, c.hosts, c.scope, c.expired])
		.toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))
	const callerScopesStartedAt = nowMs()
	const callerScopes = await readCredentialCallerScopes({
		env: input.env,
		cache,
		ownerId: input.ownerId,
		packageIds:
			input.callerScopePackageIds ?? input.packages.map((pkg) => pkg.id),
		excludedAppPackageIds: input.excludedAppPackageIds,
		keyPackageIds: [...packageKeys.keys()],
		credentialsDigest: await sha256Hex(
			JSON.stringify([
				credentialsDigest,
				packageKeyRows,
				// Expiry flips without a row change; the scopes pick keys by it.
				[...packageKeys.values()].flat().map((key) => [key.id, key.expired]),
			]),
		),
		concurrency: budget.concurrency,
		paging: input.callerScopePaging,
		pass: input.callerScopePass,
		timeoutMs:
			budget.callerScopesBudgetMs ??
			packageTransferCredentialUseBudget.callerScopesBudgetMs,
	})
	callerScopesMs = nowMs() - callerScopesStartedAt
	const cacheKeyFor = async (pkg: CredentialUsePackage) => {
		const dependencies = dependenciesBySource.get(pkg.sourceId)
		return `credential-use:v${credentialUseScannerVersion}:${await sha256Hex(
			JSON.stringify({
				owner: input.ownerId,
				package: [pkg.id, pkg.name, pkg.sourceId],
				commit: servingCommit.get(pkg.sourceId) ?? null,
				source: sourceStamp.get(pkg.sourceId) ?? null,
				publishedSourcesDigest,
				artifacts: (artifactsBySource.get(pkg.sourceId) ?? []).map((row) => [
					row.kv_key,
					row.dependencies_json,
					row.bundle_sha256,
					row.updated_at,
				]),
				dependencies:
					dependencies === null || dependencies === undefined
						? null
						: dependencies.map((dependency) => [
								dependency.name,
								dependency.sourceId,
								dependency.publishedCommit,
								artifactsForDependency(dependency)?.map((row) => [
									row.kv_key,
									row.bundle_sha256,
									row.updated_at,
								]) ?? null,
							]),
				mappings: (mappingsByPackage.get(pkg.id) ?? []).map((row) => [
					row.need_key,
					row.target,
					row.person_user_id,
					row.enablement_id,
					row.credential_ids_json,
					row.grandfathered_json,
				]),
				keys: (packageKeys.get(pkg.id) ?? []).map((key) => [
					key.id,
					key.name,
					key.kind,
					key.provider,
					key.hosts,
					key.expired,
				]),
				credentials: credentialsDigest,
				callerScopes: callerScopes
					? (callerScopes.byPackage.get(pkg.id) ?? [])
					: null,
				publisher: callerScopes?.publisherByPackage.get(pkg.id) ?? null,
			}),
		)}`
	}
	if (input.digestsOnly) {
		return await Promise.all(
			input.packages.map(async (pkg) => ({
				package_id: pkg.id,
				package: pkg.name,
				status: 'resolved' as const,
				uses: [],
				digest: await cacheKeyFor(pkg),
			})),
		)
	}
	const readCached = async (
		key: string,
		pkg: CredentialUsePackage,
	): Promise<PackageCredentialUse | null> => {
		if (!cache) return null
		try {
			const cached = await withDeadline(
				{ label: 'credential_use_cache.get', timeoutMs: outboundTimeoutMs.kv },
				() => cache.get<PackageCredentialUse>(key, 'json'),
			)
			return cached && cached.package_id === pkg.id && !cached.deferred
				? cached
				: null
		} catch (error) {
			reportHandledError('package-transfer-credential-use-cache', error)
			return null
		}
	}
	const storeCached = async (key: string, result: PackageCredentialUse) => {
		if (!cache) return
		try {
			await withDeadline(
				{ label: 'credential_use_cache.put', timeoutMs: outboundTimeoutMs.kv },
				() =>
					cache.put(key, JSON.stringify(result), {
						expirationTtl: credentialUseCacheTtlSeconds,
					}),
			)
		} catch (error) {
			reportHandledError('package-transfer-credential-use-cache', error)
		}
	}

	return await mapWithConcurrency(
		input.packages,
		budget.concurrency,
		async (pkg): Promise<PackageCredentialUse> => {
			if (dependencyMetadataExhausted) {
				const deps = dependenciesBySource.get(pkg.sourceId) ?? []
				if (
					deps.some(
						(dep) => !loadedDependencyArtifactSourceIds.has(dep.sourceId),
					)
				) {
					return {
						package_id: pkg.id,
						package: pkg.name,
						status: 'unknown',
						unknown_reason: 'credential metadata not read (scan budget)',
						deferred: true,
						uses: [],
					}
				}
			}
			const lead = pkg.id === leadId
			const digest = await cacheKeyFor(pkg)
			const cacheKey = cache ? digest : null
			const cached = cacheKey ? await readCached(cacheKey, pkg) : null
			if (cached) return { ...cached, cached: true, digest }
			if (overBudget(lead)) {
				return {
					package_id: pkg.id,
					package: pkg.name,
					status: 'unknown',
					unknown_reason: 'not scanned (scan budget)',
					deferred: true,
					uses: [],
					digest,
				}
			}
			const uses = new Map<string, PackageCredentialUseEntry>()
			let budgetHit = false
			let scopesDeferred = false
			let transient = false
			const add = (entry: PackageCredentialUseEntry) => {
				const key = [
					entry.credential_id,
					entry.via ?? '',
					entry.how,
					entry.ref,
				].join('\u0000')
				if (!uses.has(key)) uses.set(key, entry)
			}
			const unknown: Array<string> = []
			const ownMappings = mappingsByPackage.get(pkg.id) ?? []

			const commit = servingCommit.get(pkg.sourceId)
			const ownKeys = packageKeys.get(pkg.id) ?? []
			let needs: Array<SavedCredentialNeed> | null = null
			if (!commit) {
				unknown.push('not published')
			} else if (!kv) {
				unknown.push('bundle store not bound')
			} else if (overBudget(lead)) {
				budgetHit = true
				unknown.push('needs closure not read (scan budget)')
			} else {
				countRead(lead)
				try {
					const parsed = await readCredentialNeedsForScan({
						env: input.env,
						ownerId: input.ownerId,
						sourceId: pkg.sourceId,
						publishedCommit: commit,
					})
					needs = parsed ? savedCredentialNeeds(parsed) : null
				} catch (error) {
					reportHandledError('package-transfer-credential-use-needs', error)
					needs = null
					transient = true
				}
				if (transient) {
					unknown.push('needs closure read failed')
				} else if (!needs) {
					unknown.push(
						'no stored needs closure; ask the package owner to republish',
					)
				} else {
					for (const need of needs) {
						if (need.supplier === 'executor') continue
						if (!callerScopes) {
							scopesDeferred = true
							unknown.push(callerScopesDeferredReason)
							break
						}
						const needPackageIds = new Set([pkg.id])
						if (need.from) {
							const currentId = packageIdByName.get(need.from)
							const redirectedId = redirectedPackageIdByName.get(
								need.from.toLowerCase(),
							)
							let found = false
							for (const dependency of dependenciesBySource.get(pkg.sourceId) ??
								[]) {
								const id =
									dependency.packageId ??
									packageIdBySource.get(dependency.sourceId)
								if (
									id &&
									(dependency.name === need.from ||
										id === currentId ||
										id === redirectedId)
								) {
									needPackageIds.add(id)
									found = true
								}
							}
							if (currentId) {
								needPackageIds.add(currentId)
								found = true
							}
							if (!found) {
								unknown.push(
									`could not identify the credential need's declaring package: ${need.from}`,
								)
							}
						}
						const layers = ownMappings.filter(
							(row) => row.need_key === need.key,
						)
						const orgRow = layers.find((row) => row.target === 'org')
						const org = parseCredentialMappingIds(
							orgRow?.credential_ids_json ?? '',
						)
						const personDefaults = new Map(
							layers
								.filter((row) => row.target === 'mine')
								.map((row) => [
									row.person_user_id,
									parseCredentialMappingIds(row.credential_ids_json),
								]),
						)
						const overrides = new Map(
							layers
								.filter((row) => row.target === 'enablement')
								.map((row) => [
									row.enablement_id,
									parseCredentialMappingIds(row.credential_ids_json),
								]),
						)
						const resolvedUses = new Map<string, PackageCredentialUseEntry>()
						for (const scope of callerScopes.byPackage.get(pkg.id) ?? []) {
							const keys = new Map(scope.keysByPackage)
							for (const needPackageId of needPackageIds) {
								const resolution = resolveDeclaredCredentialNeed(
									need,
									[...scope.credentials, ...(keys.get(needPackageId) ?? [])],
									{
										org,
										grandfatheredJson: orgRow?.grandfathered_json ?? undefined,
										mine: personDefaults.get(scope.personId),
										trigger: scope.enablementId
											? overrides.get(scope.enablementId)
											: null,
									},
									scope.personId ===
										callerScopes.publisherByPackage.get(pkg.id),
								)
								const credentials =
									resolution.mapping?.status === 'ready'
										? resolution.mapping.credentials
										: resolution.auto?.status === 'ambiguous'
											? resolution.auto.candidates
											: resolution.auto?.autoPick
												? [resolution.auto.autoPick]
												: []
								for (const credential of credentials) {
									if (!resolution.mapping && resolvedUses.has(credential.id))
										continue
									resolvedUses.set(credential.id, {
										credential_id: credential.id,
										credential: credential.name,
										via: need.from ?? null,
										how: resolution.mapping ? 'mapping' : 'auto',
										ref: need.key,
									})
								}
							}
						}
						for (const use of resolvedUses.values()) add(use)
					}
				}
			}

			// Retention keeps the serving commit's rows, so none means the
			// package has no runtime entry points and runs no code.
			const ownArtifacts = artifactsBySource.get(pkg.sourceId) ?? []
			const dependencies = dependenciesBySource.get(pkg.sourceId)
			if (dependencies === null) unknown.push('unreadable dependency graph')
			const bundles: Array<{ kvKey: string; via: string | null }> =
				ownArtifacts.map((row) => ({ kvKey: row.kv_key, via: null }))
			for (const dependency of dependencies ?? []) {
				const imported = artifactsForDependency(dependency)
				if (!imported || imported.length === 0) {
					unknown.push(`no bundle for ${dependency.name}`)
					continue
				}
				for (const row of imported) {
					bundles.push({ kvKey: row.kv_key, via: dependency.name })
				}
			}
			let bundlesRead = 0
			for (const bundle of bundles) {
				const names = await readCode(bundle.kvKey, lead)
				if (names === 'unbound') {
					unknown.push('bundle store not bound')
					continue
				}
				if (names === 'skipped') {
					budgetHit = true
					unknown.push(
						bundle.via
							? `bundle of ${bundle.via} not read (scan budget)`
							: 'bundle not read (scan budget)',
					)
					continue
				}
				bundlesRead += 1
				if (names === 'oversized') {
					unknown.push(
						bundle.via
							? `bundle of ${bundle.via} exceeds the scan byte budget`
							: 'bundle exceeds the scan byte budget',
					)
					continue
				}
				if (names === 'missing') {
					unknown.push(
						bundle.via ? `bundle of ${bundle.via} missing` : 'bundle missing',
					)
					continue
				}
				for (const [how, set, pinned] of [
					['name', names.placeholders, false],
					['name', names.userScoped, true],
					['literal', names.literals, false],
				] as const) {
					for (const name of set) {
						// A live package Key of that name shadows the org's secret,
						// unless the placeholder pins `|scope=user`.
						const shadow = pinned
							? []
							: ownKeys.filter((key) => key.name === name && !key.expired)
						for (const credential of shadow.length > 0
							? shadow
							: (byName.get(name) ?? [])) {
							if (
								how === 'literal' &&
								(names.placeholders.has(name) || names.userScoped.has(name))
							)
								continue
							add({
								credential_id: credential.id,
								credential: credential.name,
								via: bundle.via,
								how,
								ref: name,
							})
						}
					}
				}
			}
			// The lead read past the page budget and still ran out: another
			// page would stop at the same place, so it is unknown, not deferred.
			// Missing caller scopes are never the package's size: always retried.
			const tooLarge =
				lead &&
				budgetHit &&
				!scopesDeferred &&
				(leadIsFinal || leadReads >= budget.maxReads)
			const reasons = [
				...new Set(
					tooLarge
						? [
								...unknown.filter(
									(reason) => !reason.endsWith('(scan budget)'),
								),
								`too large to scan: read ${bundlesRead} of ${bundles.length} bundles within ${leadBudgetMs / 1000}s and ${budget.maxReads} reads`,
							]
						: unknown,
				),
			].toSorted()
			const onlyBudget =
				!tooLarge &&
				(budgetHit || scopesDeferred) &&
				reasons.every((reason) => reason.endsWith('(scan budget)'))
			const result: PackageCredentialUse = {
				package_id: pkg.id,
				package: pkg.name,
				status: reasons.length > 0 ? 'unknown' : 'resolved',
				...(reasons.length > 0 ? { unknown_reason: reasons.join('; ') } : {}),
				...(onlyBudget ? { deferred: true as const } : {}),
				uses: [...uses.values()].toSorted(
					(a, b) =>
						a.credential.localeCompare(b.credential) ||
						(a.via ?? '').localeCompare(b.via ?? '') ||
						a.how.localeCompare(b.how) ||
						a.ref.localeCompare(b.ref),
				),
			}
			// Unknowns are rescanned: a bundle or closure KV has not exposed yet
			// would otherwise stay unknown for the whole TTL.
			if (cacheKey && !transient && result.status === 'resolved')
				await storeCached(cacheKey, result)
			return { ...result, digest }
		},
	)
}
