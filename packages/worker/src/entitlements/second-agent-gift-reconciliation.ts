import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	kv,
	d1,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { countConnectedAgentEcosystems } from '#universal/onboarding-agent-ecosystems.ts'
import { loadInboundMcpAgentKinds } from '#worker/connected-mcp-agents.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { joinOrgsOnPersonalOrgIdSql } from '#worker/orgs/personal-org-sql.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { applySecondAgentGiftInvoiceCredits } from './second-agent-gift-invoice-credit.ts'
import { evaluateSecondAgentStandardGift } from './second-agent-standard-gift.ts'

export const secondAgentGiftCursorKey =
	'maintenance:second-agent-standard-gift:cursor'
const batchSize = 8

/**
 * Repairs missed OAuth-completion evaluations, including existing eligible people.
 * Each tick scans at most eight people. The cursor moves to each person before
 * their grants are listed, so a person whose listing fails, or kills the
 * isolate, is skipped next tick and retried on the next sweep wrap instead of
 * replaying the same batch every tick.
 * KV is only a scan hint: stale/concurrent cursors can repeat work, while the D1
 * conditional gift write is authoritative and never extends an existing gift.
 * Each tick then applies queued paid-plan invoice credits when Stripe is
 * configured.
 */
export const reconcileSecondAgentStandardGifts = Effect.fn(
	'second-agent-gift-reconciliation.reconcileSecondAgentStandardGifts',
)(function* (input: { env: Env; now: Date }) {
	const helpers = yield* legacy(
		'second-agent-gift-reconciliation.reconcileSecondAgentStandardGifts.resolveOAuthHelpers',
		() => resolveOAuthHelpers<OAuthGrantListHelpers>(input.env),
	)
	if (!helpers || !input.env.OAUTH_KV) {
		return yield* Effect.fail(
			new Error('Second-agent gift reconciliation requires OAuth storage.'),
		)
	}
	const after =
		(yield* kv(
			'second-agent-gift-reconciliation.reconcileSecondAgentStandardGifts.get',
			() => input.env.OAUTH_KV.get(secondAgentGiftCursorKey),
		)) ?? ''
	const page = yield* d1(
		'second-agent-gift-reconciliation.reconcileSecondAgentStandardGifts.all',
		() =>
			input.env.APP_DB.prepare(
				`SELECT u.stable_user_id FROM users u
		 ${joinOrgsOnPersonalOrgIdSql}
		 WHERE u.stable_user_id > ?
		 ${andLiveDeletedAtSql('u')} ${andLiveDeletedAtSql('o')}
		 AND u.deleting_at IS NULL AND o.deleting_at IS NULL
		 AND o.second_agent_standard_gift_granted_at IS NULL
		 ORDER BY u.stable_user_id LIMIT ?`,
			)
				.bind(after, batchSize)
				.all<{ stable_user_id: string }>(),
	)
	let granted = 0
	let failed = 0
	for (const row of page.results) {
		yield* kv(
			'second-agent-gift-reconciliation.reconcileSecondAgentStandardGifts.put',
			() =>
				input.env.OAUTH_KV.put(secondAgentGiftCursorKey, row.stable_user_id),
		)
		{
			const attempt = yield* Effect.result(
				Effect.gen(function* () {
					// Match OAuth completion: all of the person's ecosystems count, but
					// evaluateSecondAgentStandardGift writes only their personal org.
					const agents = yield* legacy(
						'second-agent-gift-reconciliation.reconcileSecondAgentStandardGifts.loadInboundMcpAgentKinds',
						() =>
							loadInboundMcpAgentKinds(
								helpers,
								ownerIdFromStored(row.stable_user_id),
							),
					)
					const result = yield* evaluateSecondAgentStandardGift({
						db: input.env.APP_DB,
						stableUserId: row.stable_user_id,
						ecosystemCount: countConnectedAgentEcosystems(agents),
						now: input.now,
					})
					if (result.outcome === 'granted') granted += 1
				}),
			)
			if (attempt._tag === 'Failure') {
				const error =
					attempt.failure instanceof OutboundCallError
						? outboundCause(attempt.failure)
						: attempt.failure

				failed += 1
				console.warn(
					'second-agent-gift-reconciliation-failed',
					row.stable_user_id,
					error,
				)
			}
		}
	}
	// A partial page ends the sweep; the next tick starts over.
	if (page.results.length < batchSize) {
		yield* kv(
			'second-agent-gift-reconciliation.reconcileSecondAgentStandardGifts.put',
			() => input.env.OAUTH_KV.put(secondAgentGiftCursorKey, ''),
		)
	}
	const invoiceCredits = input.env.STRIPE_SECRET_KEY?.trim()
		? yield* applySecondAgentGiftInvoiceCredits({
				env: input.env,
				now: input.now,
			})
		: null
	return { scanned: page.results.length, granted, failed, invoiceCredits }
})
