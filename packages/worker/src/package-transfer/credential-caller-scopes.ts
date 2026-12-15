import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { readStoredApiTokenScopes } from '#worker/api-tokens/scopes.ts'
import { withoutAccessCacheWrites } from '#worker/authorization/access-compile.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import {
	listUsableCredentials,
	listUsableCredentialsByPackage,
	liveUsableCredentials,
	type UsableCredential,
} from '#worker/credentials/credential-candidates.ts'
import { listEnablementsForOrg } from '#worker/enablements/repo.ts'
import { logOrgTransferPhase } from '#worker/org-transfer/diagnostics.ts'
import { loadEnablementRunIdentity } from '#worker/enablements/run-gate.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { readPackageAppRunsAs } from '#worker/package-runtime/package-app-authority.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import {
	deriveRequestContext,
	enablementIdOf,
} from '#worker/request-context/request-context.ts'

type CallerPool = {
	personId: string
	enablementId: string | null
	credentials: Array<UsableCredential>
	keysByPackage: Array<[string, Array<UsableCredential>]>
}

export function createCallerScopePass() {
	let snapshot: Promise<ScopeInputs> | undefined
	let verify: (() => Promise<boolean>) | undefined
	let cached: ReturnType<typeof readCachedScopes> | undefined
	let key: string | undefined
	let credentialsDigest: string | undefined
	let changed = false
	return {
		read(input: ScopeInput) {
			return (snapshot ??= readScopeInputs(input))
		},
		async cacheKey(input: ScopeInput, inputs: ScopeInputs) {
			if (
				credentialsDigest !== undefined &&
				credentialsDigest !== input.credentialsDigest
			) {
				changed = true
				return null
			}
			if (key === undefined) {
				credentialsDigest = input.credentialsDigest
				const expected = await scopeCacheKey(input, inputs)
				key = expected
				verify = async () =>
					(await scopeCacheKey(input, await readScopeInputs(input))) ===
					expected
			}
			return key
		},
		readCache(cache: KVNamespace, cacheKey: string) {
			return (cached ??= readCachedScopes(cache, cacheKey))
		},
		async unchanged() {
			return !changed && ((await verify?.()) ?? snapshot === undefined)
		},
		key: () => key,
	}
}

type CredentialCallerScopes = {
	byPackage: Map<string, Array<CallerPool>>
	publisherByPackage: Map<string, string | null>
}

/** Bump when the computed scopes change shape or meaning. */
const callerScopesCacheVersion = 2
/**
 * Pages can reuse computed scopes while their recorded inputs match.
 * The TTL bounds cache reuse.
 */
const callerScopesCacheTtlSeconds = 900

type CachedCallerScopes = {
	version: number
	/** `all` covers every candidate package. */
	callers: Array<{ pool: CallerPool; packages: 'all' | Array<string> }>
}

type ScopeInput = {
	env: Env
	cache?: KVNamespace
	ownerId: string
	/**
	 * The packages scanned. With `excludedAppPackageIds` (a source scan), the
	 * scopes cover every staying package instead, so all pages share them.
	 */
	packageIds: ReadonlyArray<string>
	excludedAppPackageIds?: ReadonlySet<string>
	keyPackageIds: ReadonlyArray<string>
	/** Digest of the org's reachable credentials and package keys. */
	credentialsDigest: string
	concurrency: number
	/** Scope computation budget per caller batch, or for all callers inline. */
	timeoutMs: number
	paging?: CallerScopePaging
	pass?: ReturnType<typeof createCallerScopePass>
}

const callerScopePageSize = 16
export const callerScopesDeferredReason =
	'credential caller scopes not enumerated (scan budget)'

type ScopeRequest = {
	cacheKey: string
	input: {
		ownerId: string
		keyPackageIds: ReadonlyArray<string>
		concurrency: number
		timeoutMs: number
	}
	inputs: ScopeInputs
}

export type CallerScopeEvidence = {
	cacheKey: string
	scopes: CachedCallerScopes
	readAt: string
}

export type CallerScopePaging =
	| {
			mode: 'request' | 'reuse'
			evidence?: CallerScopeEvidence
			durableRetry?: boolean
	  }
	| {
			mode: 'completed'
			evidence: CallerScopeEvidence
			refresh: boolean
			durableRetry?: boolean
			validated: () => void
	  }

export type CallerScopeCheckpoint = <T>(
	name: string,
	work: () => Promise<T>,
) => Promise<T>

class CallerScopesNeedPages extends Error {
	readonly request: ScopeRequest

	constructor(request: ScopeRequest) {
		super('Caller scopes need durable pages')
		this.request = request
	}
}

export async function withCallerScopePages<T extends object>(input: {
	env: Env
	name: string
	checkpoint: CallerScopeCheckpoint
	work: (paging: CallerScopePaging) => Promise<T>
	evidence?: CallerScopeEvidence
	onEvidence?: (evidence: CallerScopeEvidence) => void
	retryUntil?: () => number
}): Promise<T> {
	const { env, name, checkpoint, work } = input
	const run = <R>(stepName: string, work: () => Promise<R>) =>
		checkpoint(stepName, async () => {
			try {
				return await work()
			} catch (error) {
				if (!(error instanceof CallerScopesNeedPages)) throw error
				return { callerScopeRequest: error.request }
			}
		})
	const first = await run(name, () =>
		work({
			mode: 'request',
			evidence: input.evidence,
			durableRetry: Boolean(input.retryUntil),
		}),
	)
	if (!('callerScopeRequest' in first)) return first
	let request = first.callerScopeRequest as ScopeRequest
	for (let attempt = 0; ; attempt++) {
		const refresh =
			attempt === 0 ||
			Boolean(input.retryUntil && Date.now() < input.retryUntil())
		const { cacheKey, input: scopeInput, inputs } = request
		const callers = scopeCallers(inputs)
		const scopes: CachedCallerScopes = {
			version: callerScopesCacheVersion,
			callers: [],
		}
		const batchName =
			attempt === 0
				? name
				: attempt === 1
					? `${name} refreshed`
					: `${name} refreshed ${attempt}`
		for (let start = 0; start < callers.length; start += callerScopePageSize) {
			const batch = callers.slice(start, start + callerScopePageSize)
			const loadBatch = async (
				name: string,
				batch: typeof callers,
				retry: boolean,
			): Promise<CachedCallerScopes> => {
				try {
					return await checkpoint(name, async () => {
						if (input.retryUntil && Date.now() >= input.retryUntil())
							throw new Error(callerScopesDeferredReason)
						const scopes = await computeScopes(
							{
								...scopeInput,
								env,
								timeoutMs: Math.min(
									scopeInput.timeoutMs,
									(input.retryUntil?.() ?? Infinity) - Date.now(),
								),
							},
							inputs.candidates,
							batch,
						)
						if (!scopes) throw new Error(callerScopesDeferredReason)
						return scopes
					})
				} catch (error) {
					if (
						!retry ||
						!input.retryUntil ||
						Date.now() >= input.retryUntil() ||
						!(
							error instanceof Error &&
							error.message.includes(callerScopesDeferredReason)
						)
					)
						throw error
					if (batch.length < 2) return loadBatch(`${name} retry`, batch, false)
					const middle = Math.ceil(batch.length / 2)
					const first = await loadBatch(
						`${name} retry 1`,
						batch.slice(0, middle),
						true,
					)
					const second = await loadBatch(
						`${name} retry 2`,
						batch.slice(middle),
						true,
					)
					return {
						version: callerScopesCacheVersion,
						callers: [...first.callers, ...second.callers],
					}
				}
			}
			const computed = await loadBatch(
				`${batchName} caller scopes ${start / callerScopePageSize + 1}`,
				batch,
				true,
			)
			for (const caller of computed.callers) scopes.callers.push(caller)
		}
		const evidence = { cacheKey, scopes, readAt: inputs.now }
		const result = await run(`${batchName} with caller scopes`, async () => {
			let validated = false
			const value = await work({
				mode: 'completed',
				evidence,
				refresh,
				durableRetry: Boolean(input.retryUntil),
				validated: () => {
					validated = true
				},
			})
			return { value, validated }
		})
		if ('value' in result) {
			if (result.validated) input.onEvidence?.(evidence)
			return result.value
		}
		request = result.callerScopeRequest
		if (attempt >= 1 && (!input.retryUntil || Date.now() >= input.retryUntil()))
			break
	}
	throw new Error(callerScopesDeferredReason)
}

/**
 * Credential pools per runnable package. Returns null on input-read or inline
 * computation failure. With durable paging, requests caller batches on a large
 * cache miss and rechecks the input digest before using completed batches.
 */
export async function readCredentialCallerScopes(
	input: ScopeInput,
): Promise<CredentialCallerScopes | null> {
	let inputs: ScopeInputs
	try {
		inputs = await withDeadline(
			{
				label: 'credential_use.caller_scope_inputs',
				timeoutMs: outboundTimeoutMs.d1,
			},
			() => input.pass?.read(input) ?? readScopeInputs(input),
		)
	} catch (error) {
		reportHandledError('package-transfer-credential-use-caller-scopes', error)
		if (input.paging?.durableRetry) throw new Error(callerScopesDeferredReason)
		return null
	}
	const { cache, ownerId, keyPackageIds, concurrency, timeoutMs } = input
	const cacheKey = await (input.pass?.cacheKey(input, inputs) ??
		scopeCacheKey(input, inputs))
	if (!cacheKey) return null
	const paging = input.paging
	const expand = (
		scopes: CachedCallerScopes,
		candidates = inputs.candidates,
	): CredentialCallerScopes => ({
		byPackage: expandScopes(scopes, candidates, input.packageIds),
		publisherByPackage: new Map(
			inputs.apps.map((app) => [app.package_id, app.published_by_person_id]),
		),
	})
	if (
		paging?.evidence?.cacheKey === cacheKey &&
		(paging.mode === 'completed' ||
			Date.parse(inputs.now) - Date.parse(paging.evidence.readAt) <
				callerScopesCacheTtlSeconds * 1_000)
	) {
		const { scopes } = paging.evidence
		if (paging.mode === 'completed') {
			paging.validated()
			if (cache) await storeCachedScopes(cache, cacheKey, scopes)
		}
		return expand(scopes)
	}
	const request = () =>
		new CallerScopesNeedPages({
			cacheKey,
			input: { ownerId, keyPackageIds, concurrency, timeoutMs },
			inputs,
		})
	if (paging?.mode === 'completed') {
		if (paging.refresh) throw request()
		throw new Error(callerScopesDeferredReason)
	}
	const cached = cache
		? await (input.pass?.readCache(cache, cacheKey) ??
				readCachedScopes(cache, cacheKey))
		: null
	if (cached) return expand(cached)
	if (paging?.mode === 'reuse') {
		const requested = new Set(input.packageIds)
		const candidates = inputs.candidates.filter((id) => requested.has(id))
		const scopes = await computeScopes(
			input,
			candidates,
			scopeCallers(inputs),
			{
				batchSize: callerScopePageSize,
			},
		)
		return scopes && expand(scopes, candidates)
	}
	const callers = scopeCallers(inputs)
	if (paging?.mode === 'request' && callers.length > callerScopePageSize)
		throw request()
	const computed = await computeScopes(input, inputs.candidates, callers)
	if (!computed && paging?.mode === 'request' && paging.durableRetry)
		throw request()
	if (!computed) return null
	if (cache) await storeCachedScopes(cache, cacheKey, computed)
	return expand(computed)
}

async function scopeCacheKey(input: ScopeInput, inputs: ScopeInputs) {
	return `credential-caller-scopes:v${callerScopesCacheVersion}:${await sha256Hex(
		JSON.stringify({
			owner: input.ownerId,
			candidates: inputs.candidates,
			excluded: input.excludedAppPackageIds
				? [...input.excludedAppPackageIds].toSorted()
				: null,
			keyPackageIds: input.keyPackageIds,
			credentials: input.credentialsDigest,
			people: inputs.people,
			tokens: inputs.tokens,
			enablements: inputs.enablements,
			apps: inputs.apps,
			access: inputs.access,
		}),
	)}`
}

async function computeScopes(
	input: ScopeRequest['input'] & { env: Env },
	candidates: ReadonlyArray<string>,
	callers: ReadonlyArray<ScopeCaller>,
	options?: { batchSize: number },
) {
	try {
		return await withDeadline(
			{ label: 'credential_use.caller_scopes', timeoutMs: input.timeoutMs },
			async (signal) => {
				const runBatch = (batch: ReadonlyArray<ScopeCaller>) =>
					runWithRequestContext(
						new Request('https://credential-scan.invalid'),
						() =>
							withoutAccessCacheWrites(() =>
								loadScopes(input, candidates, batch, signal),
							),
					)
				if (!options) return runBatch(callers)
				const scopes: CachedCallerScopes = {
					version: callerScopesCacheVersion,
					callers: [],
				}
				for (
					let offset = 0;
					offset < callers.length;
					offset += options.batchSize
				) {
					signal.throwIfAborted()
					const batch = callers.slice(offset, offset + options.batchSize)
					const started = Date.now()
					logOrgTransferPhase('under-lease caller batch start', {
						callers: batch.length,
					})
					const result = await runBatch(batch)
					logOrgTransferPhase('under-lease caller batch complete', {
						durationMs: Date.now() - started,
						callers: batch.length,
						resolved: result.callers.length,
					})
					scopes.callers.push(...result.callers)
				}
				return scopes
			},
		)
	} catch (error) {
		reportHandledError('package-transfer-credential-use-caller-scopes', error)
		return null
	}
}

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(text),
	)
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

async function readCachedScopes(cache: KVNamespace, key: string) {
	try {
		const cached = await withDeadline(
			{
				label: 'credential_caller_scopes.get',
				timeoutMs: outboundTimeoutMs.kv,
			},
			() => cache.get<CachedCallerScopes>(key, 'json'),
		)
		return cached?.version === callerScopesCacheVersion ? cached : null
	} catch (error) {
		reportHandledError('package-transfer-credential-use-caller-scopes', error)
		return null
	}
}

async function storeCachedScopes(
	cache: KVNamespace,
	key: string,
	scopes: CachedCallerScopes,
) {
	try {
		await withDeadline(
			{
				label: 'credential_caller_scopes.put',
				timeoutMs: outboundTimeoutMs.kv,
			},
			() =>
				cache.put(key, JSON.stringify(scopes), {
					expirationTtl: callerScopesCacheTtlSeconds,
				}),
		)
	} catch (error) {
		reportHandledError('package-transfer-credential-use-caller-scopes', error)
	}
}

/** Scopes of the requested packages only; the cache covers every candidate. */
function expandScopes(
	scopes: CachedCallerScopes,
	candidates: ReadonlyArray<string>,
	requested: ReadonlyArray<string>,
): CredentialCallerScopes['byPackage'] {
	const requestedIds = new Set(requested)
	const requestedCandidates = candidates.filter((id) => requestedIds.has(id))
	const byPackage: CredentialCallerScopes['byPackage'] = new Map()
	for (const { pool, packages } of scopes.callers) {
		const ids =
			packages === 'all'
				? requestedCandidates
				: packages.filter((id) => requestedIds.has(id))
		for (const id of ids) {
			const list = byPackage.get(id)
			if (list) list.push(pool)
			else byPackage.set(id, [pool])
		}
	}
	return byPackage
}

type ScopeInputs = Awaited<ReturnType<typeof readScopeInputs>>

const scopePeople = `people AS (
	SELECT user_id FROM org_memberships WHERE org_id = ?1 AND deleted_at IS NULL
	UNION
	SELECT subject_id FROM grants
	WHERE org_id = ?1 AND subject_type = 'user' AND deleted_at IS NULL
	  AND (expires_at IS NULL OR expires_at > ?2)
	UNION
	SELECT tm.user_id FROM grants g
	JOIN teams t ON t.id = g.subject_id AND t.org_id = g.org_id AND t.deleted_at IS NULL
	JOIN team_members tm ON tm.team_id = t.id AND tm.deleted_at IS NULL
	WHERE g.org_id = ?1 AND g.subject_type = 'team' AND g.deleted_at IS NULL
	  AND (g.expires_at IS NULL OR g.expires_at > ?2)
), active_people AS (
	SELECT u.stable_user_id, u.username FROM people
	JOIN users u ON u.stable_user_id = people.user_id
	WHERE u.deleted_at IS NULL AND u.deleting_at IS NULL AND u.suspended_at IS NULL
)`

/** The rows the scopes are computed from; their digest keys the cache. */
async function readScopeInputs({
	env,
	ownerId,
	packageIds,
	excludedAppPackageIds,
}: ScopeInput) {
	const db = env.APP_DB
	const now = new Date().toISOString()
	const [people, tokens, enablements, apps, candidates, access] =
		await Promise.all([
			db
				.prepare(
					`WITH ${scopePeople}
			SELECT stable_user_id, username FROM active_people ORDER BY stable_user_id`,
				)
				.bind(ownerId, now)
				.all<{ stable_user_id: string; username: string | null }>(),
			db
				.prepare(
					`WITH ${scopePeople}
			 SELECT id, user_id, profile_id, scopes_json FROM api_tokens
			 WHERE (org_id = ?1 OR org_binding = 'user')
			   AND user_id IN (SELECT stable_user_id FROM active_people)
			   AND deleted_at IS NULL AND revoked_at IS NULL AND expires_at > ?2
			 ORDER BY id`,
				)
				.bind(ownerId, now)
				.all<{
					id: string
					user_id: string
					profile_id: string | null
					scopes_json: string
				}>(),
			listEnablementsForOrg({ db, orgId: ownerId }),
			db
				.prepare(
					excludedAppPackageIds
						? `SELECT a.package_id, a.profile_id, a.published_by_person_id,
					     a.publisher_unknown, a.updated_at
					   FROM package_app_authority a
					   JOIN saved_packages p ON p.id = a.package_id AND p.user_id = a.owner_id
					   WHERE a.owner_id = ? AND p.deleted_at IS NULL AND p.source_id IS NOT NULL
					     AND a.package_id NOT IN (SELECT value FROM json_each(?))
					   ORDER BY a.package_id`
						: `SELECT package_id, profile_id, published_by_person_id,
					     publisher_unknown, updated_at
					   FROM package_app_authority WHERE owner_id = ?
					   AND package_id IN (SELECT value FROM json_each(?)) ORDER BY package_id`,
				)
				.bind(
					ownerId,
					JSON.stringify(
						excludedAppPackageIds ? [...excludedAppPackageIds] : packageIds,
					),
				)
				.all<{
					package_id: string
					profile_id: string | null
					published_by_person_id: string | null
					publisher_unknown: number
					updated_at: string
				}>(),
			excludedAppPackageIds
				? db
						.prepare(
							`SELECT id FROM saved_packages
					 WHERE user_id = ? AND deleted_at IS NULL AND source_id IS NOT NULL
					   AND id NOT IN (SELECT value FROM json_each(?))
					 ORDER BY id`,
						)
						.bind(ownerId, JSON.stringify([...excludedAppPackageIds]))
						.all<{ id: string }>()
						.then((rows) => rows.results.map((row) => row.id))
				: Promise.resolve([...packageIds].toSorted()),
			// Role and team changes bump the epoch; grant and profile edits
			// (credential grants, token profiles) move these stamps. The next
			// grant or profile expiry changes once it passes, so the key misses.
			db
				.prepare(
					`SELECT
				 (SELECT access_epoch FROM orgs WHERE id = ?1 AND deleted_at IS NULL) AS epoch,
				 (SELECT json_array(COUNT(*), MAX(updated_at))
				    FROM grants WHERE org_id = ?1 AND deleted_at IS NULL) AS grants,
				 (SELECT MIN(expires_at) FROM grants
				    WHERE org_id = ?1 AND deleted_at IS NULL AND expires_at > ?2) AS next_grant_expiry,
				 (SELECT json_array(COUNT(*), MAX(updated_at), MAX(revoked_at))
				    FROM profiles WHERE org_id = ?1) AS profiles,
				 (WITH RECURSIVE ${scopePeople}, scoped(id) AS (
				    SELECT id FROM profiles WHERE org_id = ?1
				    UNION
				    SELECT profile_id FROM api_tokens
				    WHERE (org_id = ?1 OR org_binding = 'user') AND profile_id IS NOT NULL
				      AND user_id IN (SELECT stable_user_id FROM active_people)
				      AND deleted_at IS NULL AND revoked_at IS NULL AND expires_at > ?2
				    UNION
				    SELECT p.parent_profile_id FROM profiles p JOIN scoped s ON s.id = p.id
				    WHERE p.parent_profile_id IS NOT NULL
				  )
				  SELECT MIN(p.expires_at) FROM profiles p JOIN scoped s ON s.id = p.id
				  WHERE p.expires_at > ?2) AS next_profile_expiry`,
				)
				.bind(ownerId, now)
				.first<{
					epoch: unknown
					grants: string
					next_grant_expiry: string | null
					profiles: string
					next_profile_expiry: string | null
				}>(),
		])
	return {
		now,
		people: people.results,
		tokens: tokens.results,
		enablements,
		apps: apps.results,
		candidates,
		access,
	}
}

type ScopeCaller =
	| {
			kind: 'interactive'
			person: ScopeInputs['people'][number]
			token?: ScopeInputs['tokens'][number]
	  }
	| { kind: 'trigger'; enablement: ScopeInputs['enablements'][number] }
	| { kind: 'app'; packageId: string }

function scopeCallers(inputs: ScopeInputs): Array<ScopeCaller> {
	const tokensByPerson = new Map<string, ScopeInputs['tokens']>()
	for (const token of inputs.tokens) {
		const list = tokensByPerson.get(token.user_id)
		if (list) list.push(token)
		else tokensByPerson.set(token.user_id, [token])
	}
	return [
		...inputs.people.flatMap((person): Array<ScopeCaller> => [
			{ kind: 'interactive', person },
			...(tokensByPerson.get(person.stable_user_id) ?? []).map(
				(token): ScopeCaller => ({ kind: 'interactive', person, token }),
			),
		]),
		...inputs.enablements.map((enablement): ScopeCaller => ({
			kind: 'trigger',
			enablement,
		})),
		...inputs.apps.map((app): ScopeCaller => ({
			kind: 'app',
			packageId: app.package_id,
		})),
	]
}

type Caller = {
	request: RequestContext
	appPackageId?: string
	triggerPackageId?: string
}

async function loadScopes(
	{
		env,
		ownerId,
		keyPackageIds,
		concurrency,
	}: ScopeRequest['input'] & { env: Env },
	candidates: ReadonlyArray<string>,
	callers: ReadonlyArray<ScopeCaller>,
	signal: AbortSignal,
): Promise<CachedCallerScopes> {
	const db = env.APP_DB
	const orgId = ownerIdFromStored(ownerId)
	const bindings = new Map<
		string,
		ReturnType<typeof loadLiveOrgBindingForOrg>
	>()
	const loadCaller = async (caller: ScopeCaller): Promise<Caller | null> => {
		switch (caller.kind) {
			case 'interactive': {
				const { person, token } = caller
				const binding =
					bindings.get(person.stable_user_id) ??
					loadLiveOrgBindingForOrg(db, person.stable_user_id, ownerId)
				bindings.set(person.stable_user_id, binding)
				const orgBinding = await binding
				if (!orgBinding) return null
				const user = {
					userId: personIdFromStored(person.stable_user_id),
					username: person.username ?? undefined,
				}
				return {
					request: deriveRequestContext(
						token
							? {
									user,
									orgBinding,
									source: { kind: 'api-token', tokenId: token.id },
									profileId: token.profile_id,
									scopes: readStoredApiTokenScopes(token.scopes_json),
								}
							: { user, orgBinding, source: { kind: 'session' } },
					),
				}
			}
			case 'app': {
				const app = await readPackageAppRunsAs(db, {
					orgId,
					packageId: caller.packageId,
				})
				return app.status === 'ready'
					? { request: app.request, appPackageId: caller.packageId }
					: null
			}
			case 'trigger': {
				const { enablement } = caller
				if (enablement.pause?.reason === 'profile_inactive') return null
				const identity = await loadEnablementRunIdentity(db, enablement)
				return identity
					? {
							request: identity.request,
							triggerPackageId: enablement.packageId,
						}
					: null
			}
		}
	}
	const pools = await mapWithConcurrency(
		callers,
		concurrency,
		async (caller) => {
			signal.throwIfAborted()
			const loaded = await loadCaller(caller)
			if (!loaded) return null
			const { request, appPackageId, triggerPackageId } = loaded
			if (!request.actor) return null
			const personId = request.actor.userId
			const enablementId = enablementIdOf(request)
			const access = await computeEffectivePermissions({ env, request })
			if (
				triggerPackageId &&
				!checkPermission(
					access,
					'package:execute',
					packageResource({ id: triggerPackageId, userId: ownerId }),
				).allowed
			)
				return null
			const runnable = candidates.filter(
				(id) =>
					id === appPackageId ||
					checkPermission(
						access,
						'package:execute',
						packageResource({ id, userId: ownerId }),
					).allowed,
			)
			if (runnable.length === 0) return null
			const byPackage = keyPackageIds.length
				? await listUsableCredentialsByPackage({
						env,
						request,
						packageIds: keyPackageIds,
					})
				: new Map<string, Array<UsableCredential>>()
			const credentials = liveUsableCredentials(
				await listUsableCredentials({ env, request }),
			)
			const keysByPackage = [...byPackage].flatMap(([id, usable]) => {
				const keys = liveUsableCredentials(
					usable.filter((credential) => credential.packageId === id),
				)
				return keys.length
					? [[id, keys] satisfies CallerPool['keysByPackage'][number]]
					: []
			})
			return {
				pool: { personId, enablementId, credentials, keysByPackage },
				packages:
					runnable.length === candidates.length ? ('all' as const) : runnable,
			}
		},
	)
	return {
		version: callerScopesCacheVersion,
		callers: pools.flatMap((pool) => (pool ? [pool] : [])),
	}
}
