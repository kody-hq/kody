import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	AuthorizationError,
	authorize,
	canSeeResource,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { loadConnectionUsage } from '#worker/usage/connection-usage.ts'

/**
 * Org-wide usage (other people, Automation) is billing data: owners and
 * billing admins see it. Everyone else sees only their own connections.
 */
const canReadOrgWideUsage = Effect.fn(
	'account-connection-usage.canReadOrgWideUsage',
)(function* (env: Env, request: Parameters<typeof authorize>[0]['request']) {
	return yield* Effect.gen(function* () {
		yield* legacy(
			'account-connection-usage.canReadOrgWideUsage.authorize',
			() => authorize({ env, request }, 'billing:read'),
		)
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof AuthorizationError) return false
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const loadAccountConnectionUsageData = Effect.fn(
	'account-connection-usage.loadAccountConnectionUsageData',
)(function* ({ env, user }: { env: Env; user: AuthenticatedAppUser }) {
	const orgId = ownerIdFromCaller({
		request: user.request,
		user: user.mcpUser,
	})
	const access = yield* legacy(
		'account-connection-usage.loadAccountConnectionUsageData.computeEffectivePermissions',
		() =>
			computeEffectivePermissions({
				env,
				request: user.request,
			}),
	)
	return yield* Effect.gen(function* () {
		const argument1 = yield* canReadOrgWideUsage(env, user.request)
		return yield* legacy(
			'account-connection-usage.loadAccountConnectionUsageData.loadConnectionUsage',
			() =>
				loadConnectionUsage({
					env,
					orgId,
					orgSlug: user.request.org.slug ?? user.username,
					viewerPersonId: user.mcpUser.userId,
					includeOrgWide: argument1,
					canSeePackage: (packageId) =>
						canSeeResource(
							access,
							packageResource({ id: packageId, userId: orgId }),
						),
				}),
		)
	})
})
