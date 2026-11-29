// effect-edge: Billing callbacks and waitUntil require Promises
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	kv,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { escapeHtml } from '@kody-internal/shared/escape-html.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import {
	resolveTransactionalEmailConfig,
	type TransactionalEmailEnv,
} from '#app/email/sender-config.ts'
import {
	buildBudgetLimitMessage,
	type BudgetLimitErrorDetails,
	type BudgetLimitKind,
} from '#worker/entitlements/errors.ts'
import { sendToOrgBillingRecipients } from './org-billing-emails.ts'

export const orgBudgetHitKvKeyPrefix = 'org-budget-hit:v1'
/** Long enough to cover a UTC month plus clock skew; refreshed keys expire naturally. */
export const orgBudgetHitClaimTtlSeconds = 45 * 24 * 60 * 60

export function orgBudgetHitKvKey(input: {
	orgId: string
	kind: BudgetLimitKind
	actorKey: string
	month: string
}) {
	return `${orgBudgetHitKvKeyPrefix}:${input.orgId}:${input.kind}:${input.actorKey}:${input.month}`
}

export function orgBudgetHitActorKey(input: {
	kind: BudgetLimitKind
	actorUserId: string | null
}) {
	if (input.kind === 'automation') return 'automation'
	const trimmed = input.actorUserId?.trim()
	return trimmed && trimmed.length > 0 ? trimmed : 'unknown-member'
}

export function buildBudgetHitEmailContent(input: {
	details: BudgetLimitErrorDetails
	appBaseUrl: string
}) {
	const line = buildBudgetLimitMessage(input.details)
	const billingUrl = new URL(
		`/@${input.details.orgSlug}/-/billing`,
		input.appBaseUrl,
	).toString()
	const subject = 'Organization monthly budget reached'
	const text = `${line}\n\nManage billing: ${billingUrl}`
	const html = `<p>${escapeHtml(line)}</p><p><a href="${escapeHtml(billingUrl)}">Manage billing</a></p>`
	return { subject, text, html }
}

const budgetHitAlreadyClaimed = Effect.fn(
	'org-budget-hit-emails.budgetHitAlreadyClaimed',
)(function* (input: {
	kv: KVNamespace
	key: string
}): Effect.fn.Return<'claimed' | 'unclaimed' | 'claim_check_failed', unknown> {
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				const existing = yield* kv(
					'org-budget-hit-emails.budgetHitAlreadyClaimed.get',
					() => input.kv.get(input.key),
				)
				return existing ? ('claimed' as const) : ('unclaimed' as const)
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			console.warn('org-budget-hit-claim-failed', { phase: 'get', error })
			return 'claim_check_failed'
		} else {
			return attempt.success
		}
	}
})

const putBudgetHitClaim = Effect.fn('org-budget-hit-emails.putBudgetHitClaim')(
	function* (input: { kv: KVNamespace; key: string; claimedAt: string }) {
		{
			const attempt = yield* Effect.result(
				Effect.gen(function* () {
					yield* kv('org-budget-hit-emails.putBudgetHitClaim.put', () =>
						input.kv.put(input.key, input.claimedAt, {
							expirationTtl: orgBudgetHitClaimTtlSeconds,
						}),
					)
				}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
			)
			if (attempt._tag === 'Failure') {
				const error =
					attempt.failure instanceof OutboundCallError
						? outboundCause(attempt.failure)
						: attempt.failure

				console.warn('org-budget-hit-claim-failed', { phase: 'put', error })
			}
		}
	},
)

/**
 * Notify org owners and billing members once per budget actor per UTC month.
 * Returns the number of recipient inboxes mailed.
 */
export const sendBudgetHitEmail = Effect.fn(
	'org-budget-hit-emails.sendBudgetHitEmail',
)(function* (input: {
	env: Pick<
		Env,
		| 'BUNDLE_ARTIFACTS_KV'
		| 'CLOUDFLARE_ACCOUNT_ID'
		| 'CLOUDFLARE_API_BASE_URL'
		| 'CLOUDFLARE_API_TOKEN'
	> &
		TransactionalEmailEnv
	db: D1Database
	orgId: string
	details: BudgetLimitErrorDetails
	actorUserId: string | null
	now?: Date
}): Effect.fn.Return<number, unknown> {
	const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
	if (!emailConfig) return 0

	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const month = utcMonthKey(now)
	const actorKey = orgBudgetHitActorKey({
		kind: input.details.kind,
		actorUserId: input.actorUserId,
	})
	const claimKey = orgBudgetHitKvKey({
		orgId: input.orgId,
		kind: input.details.kind,
		actorKey,
		month,
	})
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (kv) {
		const claimState = yield* budgetHitAlreadyClaimed({ kv, key: claimKey })
		if (claimState === 'claimed') return 0
	} else {
		return 0
	}

	const { subject, text, html } = buildBudgetHitEmailContent({
		details: input.details,
		appBaseUrl: emailConfig.appBaseUrl,
	})

	let anySent = false
	let recipientCount = 0
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				recipientCount = yield* sendToOrgBillingRecipients({
					db: input.db,
					orgId: input.orgId,
					sendOne: (target) =>
						runEdge(
							Effect.fn('org-budget-hit-emails.sendOne')(function* (
								recipient: typeof target,
							) {
								const sendResult = yield* legacy(
									'org-budget-hit-emails.sendOne.sendGatedTransactionalEmail',
									() =>
										sendGatedTransactionalEmail({
											db: input.db,
											config: {
												accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
												apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
												apiToken: input.env.CLOUDFLARE_API_TOKEN,
											},
											category: 'essential',
											kind: 'org_budget_hit',
											message: {
												to: recipient.email,
												from: emailConfig.fromEmail,
												subject,
												html,
												text,
											},
										}),
								)
								if (!sendResult.ok) {
									console.warn('org-budget-hit-email-skipped', {
										orgId: input.orgId,
										userId: recipient.userId,
										reason: sendResult.error ?? 'unconfigured',
									})
									return
								}
								anySent = true
							})(target),
						),
				})
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			console.warn('org-budget-hit-recipients-failed', error)
			return 0
		}
	}

	if (!anySent) return 0

	// Org audit event write is deferred until P5 AUDIT_DB helpers exist on this branch.
	if (kv) {
		yield* putBudgetHitClaim({
			kv,
			key: claimKey,
			claimedAt: now.toISOString(),
		})
	}

	console.info('org-budget-hit-emailed', {
		orgId: input.orgId,
		kind: input.details.kind,
		month,
		actorKey,
	})
	return recipientCount
})
