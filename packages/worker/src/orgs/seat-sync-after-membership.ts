import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
/**
 * After a seat-affecting membership write, sync Stripe quantity and email
 * Owners/Billing. Call from access MCP paths that add, remove, or change
 * membership roles (owner/member seats vs billing-only).
 */
import { syncOrgSeatQuantity } from '#worker/billing/seat-sync.ts'
import { optionalOrgAuditWriter } from './org-audit.ts'

export const syncSeatsAfterMembershipChange = Effect.fn(
	'orgs/seat-sync-after-membership.syncSeatsAfterMembershipChange',
)(function* (input: {
	db: D1Database
	env: Env
	orgId: string
}): Effect.fn.Return<void, unknown> {
	yield* Effect.gen(function* () {
		yield* legacy(
			'orgs/seat-sync-after-membership.syncSeatsAfterMembershipChange.syncOrgSeatQuantity',
			() =>
				syncOrgSeatQuantity({
					db: input.db,
					env: input.env,
					orgId: input.orgId,
					emailEnv: input.env,
					notifySeatChange: true,
					audit: optionalOrgAuditWriter(input.env, null),
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(function () {
				const error = Cause.squash(cause)

				console.warn('org-seat-sync-after-membership-failed', {
					orgId: input.orgId,
					error,
				})
			}),
		),
	)
})
