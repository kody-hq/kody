import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	decodeCreditLedgerCursor,
	loadOrgCreditsData,
} from '#app/org-credits-data.ts'
import {
	authorize,
	AuthorizationError,
} from '#worker/authorization/authorize.ts'
import { getOrgById } from '#worker/orgs/repo.ts'

/** The caller supplies a context bound to the explicitly authorized organization. */
export const loadAuthorizedOrgCredits = Effect.fn(
	'org-credits-access.loadAuthorizedOrgCredits',
)(function* ({
	env,
	user,
	cursor,
}: {
	env: Env
	user: AuthenticatedAppUser
	cursor?: string | null
}) {
	let canReadBilling = true
	yield* Effect.gen(function* () {
		yield* legacy('authorize.authorize', () =>
			authorize({ env, request: user.request }, 'billing:read'),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				if (!(error instanceof AuthorizationError))
					return yield* Effect.fail(error)
				canReadBilling = false
			}),
		),
	)
	const record = yield* legacy('repo.getOrgById', () =>
		getOrgById(env.APP_DB, user.request.org.id),
	)
	if (!record) return null
	return yield* loadOrgCreditsData({
		env,
		org: {
			id: user.request.org.id,
			slug: record.slug,
			displayName: record.display_name,
			personal: user.request.org.id === personalOrgIdForPerson(user.mcpUser),
		},
		viewerUserId: user.mcpUser.userId,
		canReadBilling,
		before: decodeCreditLedgerCursor(cursor ?? null),
	})
})
