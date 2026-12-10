import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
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

export async function readCredentialCallerScopes(input: {
	env: Env
	ownerId: string
	packageIds: ReadonlyArray<string>
	excludedAppPackageIds?: ReadonlySet<string>
	keyPackageIds: ReadonlyArray<string>
	concurrency: number
	timeoutMs: number
}): Promise<Map<string, Array<CallerPool>> | null> {
	try {
		return await withDeadline(
			{ label: 'credential_use.caller_scopes', timeoutMs: input.timeoutMs },
			(signal) =>
				runWithRequestContext(
					new Request('https://credential-scan.invalid'),
					() => withoutAccessCacheWrites(() => loadScopes(input, signal)),
				),
		)
	} catch (error) {
		reportHandledError('package-transfer-credential-use-caller-scopes', error)
		return null
	}
}

async function loadScopes(
	{
		env,
		ownerId,
		packageIds,
		excludedAppPackageIds,
		keyPackageIds,
		concurrency,
	}: Parameters<typeof readCredentialCallerScopes>[0],
	signal: AbortSignal,
) {
	const db = env.APP_DB
	const now = new Date().toISOString()
	const [people, tokens, enablements, apps] = await Promise.all([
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
					? `SELECT a.package_id FROM package_app_authority a
					   JOIN saved_packages p ON p.id = a.package_id AND p.user_id = a.owner_id
					   WHERE a.owner_id = ? AND p.deleted_at IS NULL AND p.source_id IS NOT NULL
					     AND a.package_id NOT IN (SELECT value FROM json_each(?))
					   ORDER BY a.package_id`
					: `SELECT package_id FROM package_app_authority WHERE owner_id = ?
					   AND package_id IN (SELECT value FROM json_each(?)) ORDER BY package_id`,
			)
			.bind(
				ownerId,
				JSON.stringify(
					excludedAppPackageIds ? [...excludedAppPackageIds] : packageIds,
				),
			)
			.all<{ package_id: string }>(),
	])
	const tokensByPerson = new Map<string, typeof tokens.results>()
	for (const token of tokens.results) {
		const list = tokensByPerson.get(token.user_id)
		if (list) list.push(token)
		else tokensByPerson.set(token.user_id, [token])
	}
	const orgId = ownerIdFromStored(ownerId)
	const interactive = await mapWithConcurrency(
		people.results,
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
		apps.results,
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
			if (!request.actor) return []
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
				return []
			const runnable = packageIds.filter(
				(id) =>
					id === appPackageId ||
					checkPermission(
						access,
						'package:execute',
						packageResource({ id, userId: ownerId }),
					).allowed,
			)
			if (runnable.length === 0) return []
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
			return runnable.map(
				(id) =>
					[
						id,
						{
							personId,
							enablementId,
							credentials,
							keysByPackage,
						},
					] as const,
			)
		},
	)
	const byPackage = new Map<string, Array<CallerPool>>()
	for (const [id, pool] of pools.flat()) {
		const list = byPackage.get(id)
		if (list) list.push(pool)
		else byPackage.set(id, [pool])
	}
	return byPackage
}
