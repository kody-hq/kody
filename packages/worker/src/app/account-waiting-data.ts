import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { AccountWaitingLoaderData } from '#universal/loader-data.ts'
import { deriveWaitingItems } from '#mcp/waiting/derive-waiting.ts'
import { listPendingInvitesForViewer } from '#app/account-organizations-data.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'

type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

export const loadAccountWaitingData = Effect.fn(
	'account-waiting-data.loadAccountWaitingData',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<AccountWaitingLoaderData, unknown> {
	const orgSlug =
		input.user.request.org.slug?.trim() || input.user.username.trim()
	if (!orgSlug) {
		return yield* Effect.fail(
			new Error('Waiting links need the signup organization slug.'),
		)
	}
	const [items, invites] = yield* Effect.all(
		[
			legacy('account-waiting-data.deriveWaitingItems', () =>
				deriveWaitingItems({
					env: input.env,
					user: {
						userId: input.user.userId,
						stableUserId: ownerIdFromCaller({
							request: input.user.request,
							user: input.user.mcpUser,
						}),
						actorStableUserId: personalOrgIdForPerson(input.user.mcpUser),
						personId: input.user.mcpUser.userId,
						email: input.user.email,
						username: input.user.username,
						emailVerified: input.user.emailVerified,
					},
					orgSlug,
					now: input.now,
					waitUntil: input.waitUntil,
				}),
			),
			listPendingInvitesForViewer(input.env, input.user),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		ok: true,
		items,
		invites,
	}
})
