import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { memoizeReadPerRequest } from '#worker/request-context.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	getFeatureFlagEvaluationsForUser,
	isFeatureEnabledForAnonymousOrg,
} from '#worker/feature-flags/service.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export function filesWorkspaceOverride(env: Env): boolean | undefined {
	if (env.FILES_COLLABORATION_ENABLED === 'false') return false
	if (
		env.WRANGLER_IS_LOCAL_DEV === 'true' &&
		env.FILES_COLLABORATION_ENABLED === 'true'
	)
		return true
}

export async function fileLinkEnabled(env: Env, orgId: string) {
	return (
		filesWorkspaceOverride(env) ??
		(await isFeatureEnabledForAnonymousOrg(
			env.APP_DB,
			'files-workspace',
			orgId,
		))
	)
}

/** The environment switch is a local-dev override or a production kill switch. */
export async function fileCollaborationEnabled(
	env: Env,
	request: RequestContext,
) {
	if (!request.actor) return false
	const override = filesWorkspaceOverride(env)
	if (override !== undefined) return override
	const { userId } = request.actor
	const orgId = request.org.id
	return memoizeReadPerRequest({
		key: `files-workspace-flag:${JSON.stringify([userId, orgId])}`,
		load: () => readFilesWorkspaceFlag(env, userId, orgId),
	})
}

async function readFilesWorkspaceFlag(
	env: Env,
	userId: NonNullable<RequestContext['actor']>['userId'],
	orgId: RequestContext['org']['id'],
) {
	const user = await env.APP_DB.prepare(
		`SELECT id FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
	)
		.bind(userId)
		.first<{ id: number }>()
	if (!user) return false
	try {
		return (
			await getFeatureFlagEvaluationsForUser(env.APP_DB, user.id, {
				orgId,
			})
		)['files-workspace'].enabled
	} catch (error) {
		// Hot path: runs per files request, so a failing flag read logs once per request.
		reportHandledError('file-collaboration-enabled-flag-read', error)
		return false
	}
}

/** Root file visibility is a workspace policy, not a change to unrelated authorization. */
export async function fileEffectivePermissions(
	env: Env,
	request: RequestContext,
	/** Shared `fileCollaborationEnabled` lookup, so callers that also need the flag resolve it once. */
	collaborationEnabled: () => Promise<boolean> = () =>
		fileCollaborationEnabled(env, request),
) {
	const { computeEffectivePermissions } =
		await import('#worker/authorization/authorize.ts')
	const { isMemberRole } = await import('#worker/orgs/admin-role-rules.ts')
	const effective = await computeEffectivePermissions({ env, request })
	return isMemberRole(request.membership?.role) &&
		(await collaborationEnabled())
		? {
				...effective,
				permissions: new Set([...effective.permissions, 'file:read' as const]),
			}
		: effective
}
