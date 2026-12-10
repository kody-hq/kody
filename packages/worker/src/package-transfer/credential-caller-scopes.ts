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

export type CredentialCallerScopes = Map<string, Array<CallerPool>>

/** Bump when the computed scopes change shape or meaning. */
const callerScopesCacheVersion = 1
/**
 * Every page of one scan reads the same scopes. The key digests every input
 * the scopes come from, so a change misses; the TTL bounds anything else.
 */
const callerScopesCacheTtlSeconds = 900

type CachedCallerScopes = {
	version: number
	/** `all` covers every candidate package. */
	callers: Array<{ pool: CallerPool; packages: 'all' | Array<string> }>
}

type ScopeInput = {
	env: Env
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
	/** Budget for computing the scopes on a cache miss, apart from the page. */
	timeoutMs: number
}

/**
 * Each scope-able caller's credential pool, per package it can run. Null
 * when the scopes could not be computed in `timeoutMs`; the caller defers
 * the packages that need them, so a later page retries.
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
			() => readScopeInputs(input),
		)
	} catch (error) {
		reportHandledError('package-transfer-credential-use-caller-scopes', error)
		return null
	}
	const cache = (input.env as Env & { CREDENTIAL_USE_CACHE_KV?: KVNamespace })
		.CREDENTIAL_USE_CACHE_KV
	const cacheKey = `credential-caller-scopes:v${callerScopesCacheVersion}:${await sha256Hex(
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
	const cached = cache ? await readCachedScopes(cache, cacheKey) : null
	if (cached) return expandScopes(cached, inputs.candidates, input.packageIds)
	let computed: CachedCallerScopes
	try {
		computed = await withDeadline(
			{ label: 'credential_use.caller_scopes', timeoutMs: input.timeoutMs },
			(signal) =>
				runWithRequestContext(
					new Request('https://credential-scan.invalid'),
					() =>
						withoutAccessCacheWrites(() => loadScopes(input, inputs, signal)),
				),
		)
	} catch (error) {
		reportHandledError('package-transfer-credential-use-caller-scopes', error)
		return null
	}
	if (cache) await storeCachedScopes(cache, cacheKey, computed)
	return expandScopes(computed, inputs.candidates, input.packageIds)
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
): CredentialCallerScopes {
	const requestedIds = new Set(requested)
	const requestedCandidates = candidates.filter((id) => requestedIds.has(id))
	const byPackage: CredentialCallerScopes = new Map()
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
					`WITH people AS (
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
			)
			SELECT u.stable_user_id, u.username FROM people
			JOIN users u ON u.stable_user_id = people.user_id
			WHERE u.deleted_at IS NULL AND u.deleting_at IS NULL AND u.suspended_at IS NULL
			ORDER BY u.stable_user_id`,
				)
				.bind(ownerId, now)
				.all<{ stable_user_id: string; username: string | null }>(),
			db
				.prepare(
					`SELECT id, user_id, profile_id, scopes_json FROM api_tokens
			 WHERE (org_id = ?1 OR org_binding = 'user')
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
				 (WITH RECURSIVE scoped(id) AS (
				    SELECT id FROM profiles WHERE org_id = ?1
				    UNION
				    SELECT profile_id FROM api_tokens
				    WHERE (org_id = ?1 OR org_binding = 'user') AND profile_id IS NOT NULL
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

async function loadScopes(
	{ env, ownerId, keyPackageIds, concurrency }: ScopeInput,
	{
		people,
		tokens,
		enablements,
		apps,
		candidates,
	}: Pick<
		ScopeInputs,
		'people' | 'tokens' | 'enablements' | 'apps' | 'candidates'
	>,
	signal: AbortSignal,
): Promise<CachedCallerScopes> {
	const db = env.APP_DB
	const tokensByPerson = new Map<string, typeof tokens>()
	for (const token of tokens) {
		const list = tokensByPerson.get(token.user_id)
		if (list) list.push(token)
		else tokensByPerson.set(token.user_id, [token])
	}
	const orgId = ownerIdFromStored(ownerId)
	const interactive = await mapWithConcurrency(
		people,
		concurrency,
		async (person) => {
			signal.throwIfAborted()
			const orgBinding = await loadLiveOrgBindingForOrg(
				db,
				person.stable_user_id,
				ownerId,
			)
			if (!orgBinding) return []
			const user = {
				userId: personIdFromStored(person.stable_user_id),
				username: person.username ?? undefined,
			}
			return [
				deriveRequestContext({ user, orgBinding, source: { kind: 'session' } }),
				...(tokensByPerson.get(person.stable_user_id) ?? []).map((token) =>
					deriveRequestContext({
						user,
						orgBinding,
						source: { kind: 'api-token', tokenId: token.id },
						profileId: token.profile_id,
						scopes: readStoredApiTokenScopes(token.scopes_json),
					}),
				),
			]
		},
	)
	const appRequests = await mapWithConcurrency(
		apps,
		concurrency,
		async ({ package_id }) => {
			signal.throwIfAborted()
			const app = await readPackageAppRunsAs(db, {
				orgId,
				packageId: package_id,
			})
			return app.status === 'ready'
				? { request: app.request, appPackageId: package_id }
				: null
		},
	)
	const triggers = await mapWithConcurrency(
		enablements,
		concurrency,
		async (enablement) => {
			signal.throwIfAborted()
			if (enablement.pause?.reason === 'profile_inactive') return null
			const identity = await loadEnablementRunIdentity(db, enablement)
			return identity
				? { request: identity.request, triggerPackageId: enablement.packageId }
				: null
		},
	)
	type Caller = {
		request: RequestContext
		appPackageId?: string
		triggerPackageId?: string
	}
	const callers: Array<Caller> = [
		...interactive.flat().map((request) => ({ request })),
		...triggers.flatMap((trigger) => (trigger ? [trigger] : [])),
		...appRequests.flatMap((app) => (app ? [app] : [])),
	]
	const pools = await mapWithConcurrency(
		callers,
		concurrency,
		async ({ request, appPackageId, triggerPackageId }) => {
			signal.throwIfAborted()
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
			const byPackage = await listUsableCredentialsByPackage({
				env,
				request,
				packageIds: keyPackageIds,
			})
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
