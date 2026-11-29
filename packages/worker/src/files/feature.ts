import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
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

export const fileLinkEnabled = Effect.fn('files.fileLinkEnabled')(function* (
	env: Env,
	orgId: string,
) {
	return (
		filesWorkspaceOverride(env) ??
		(yield* legacy('files.isFeatureEnabledForAnonymousOrg', () =>
			isFeatureEnabledForAnonymousOrg(env.APP_DB, 'files-workspace', orgId),
		))
	)
})

/** The environment switch is a local-dev override or a production kill switch. */
export const fileCollaborationEnabled = Effect.fn(
	'files.fileCollaborationEnabled',
)(function* (env: Env, request: RequestContext) {
	if (!request.actor) return false
	const override = filesWorkspaceOverride(env)
	if (override !== undefined) return override
	const actor = request.actor
	const user = yield* d1('files.findFeatureActor', () =>
		env.APP_DB.prepare(
			`SELECT id FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
		)
			.bind(actor.userId)
			.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!user) return false
	return yield* legacy('files.getFeatureFlagEvaluationsForUser', () =>
		getFeatureFlagEvaluationsForUser(env.APP_DB, user.id, {
			orgId: request.org.id,
		}),
	).pipe(
		Effect.map((flags) => flags['files-workspace'].enabled),
		Effect.catchCause(() => Effect.succeed(false)),
	)
})

/** Root file visibility is a workspace policy, not a change to unrelated authorization. */
export const fileEffectivePermissions = Effect.fn(
	'files.fileEffectivePermissions',
)(function* (
	env: Env,
	request: RequestContext,
	/** Shared `fileCollaborationEnabled` lookup, so callers that also need the flag resolve it once. */
	collaborationEnabled: () => Effect.Effect<boolean, unknown> = () =>
		fileCollaborationEnabled(env, request),
) {
	const { computeEffectivePermissions } = yield* legacy(
		'files.loadAuthorize',
		() => import('#worker/authorization/authorize.ts'),
	)
	const effective = yield* legacy('files.computeEffectivePermissions', () =>
		computeEffectivePermissions({ env, request }),
	)
	return request.membership?.role === 'member' &&
		(yield* collaborationEnabled())
		? {
				...effective,
				permissions: new Set([...effective.permissions, 'file:read' as const]),
			}
		: effective
})
