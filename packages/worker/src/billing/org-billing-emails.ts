// effect-edge: Billing callbacks and waitUntil require Promises
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outbound } from '@kody-internal/shared/effect/outbound.ts'
import { escapeHtml } from '@kody-internal/shared/escape-html.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { listOrgBillingRecipientUserIds } from '#worker/orgs/billing.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type OrgBillingRecipient = {
	userId: string
	email: string
}

/**
 * Resolve invoice-style recipients (owners and billing role) with deliverable
 * email addresses.
 */
const resolveBillingRecipientUserIds = Effect.fn(
	'org-billing-emails.resolveBillingRecipientUserIds',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<Array<string>, unknown> {
	const userIds = yield* legacy(
		'org-billing-emails.resolveBillingRecipientUserIds.listOrgBillingRecipientUserIds',
		() => listOrgBillingRecipientUserIds(db, orgId),
	)
	if (userIds.length > 0) return userIds
	// Personal orgs: membership may be omitted in tests / pre-membership rows.
	// Match equal-id (stable_user_id) or distinct personal_org_id; return the
	// person id so the email lookup hits users.stable_user_id.
	const personalOwner = yield* d1(
		'org-billing-emails.resolveBillingRecipientUserIds.first',
		() =>
			db
				.prepare(
					`SELECT stable_user_id
			 FROM users
			 WHERE (stable_user_id = ? OR personal_org_id = ?)
			   AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(orgId, orgId)
				.first<{ stable_user_id: string }>(),
	)
	return personalOwner ? [personalOwner.stable_user_id] : []
})

export const loadOrgBillingRecipientEmails = Effect.fn(
	'org-billing-emails.loadOrgBillingRecipientEmails',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<Array<OrgBillingRecipient>, unknown> {
	const userIds = yield* resolveBillingRecipientUserIds(db, orgId)
	if (userIds.length === 0) return []
	const placeholders = userIds.map(() => '?').join(', ')
	const { results } = yield* d1(
		'org-billing-emails.loadOrgBillingRecipientEmails.all',
		() =>
			db
				.prepare(
					`SELECT stable_user_id AS user_id, email
			 FROM users
			 WHERE stable_user_id IN (${placeholders})
			   AND deleting_at IS NULL
			   AND email IS NOT NULL
			   AND TRIM(email) != ''${andLiveDeletedAtSql()}`,
				)
				.bind(...userIds)
				.all<{ user_id: string; email: string }>(),
	)
	const byId = new Map(
		results.map((row) => [row.user_id, row.email.trim()] as const),
	)
	const recipients: Array<OrgBillingRecipient> = []
	for (const userId of userIds) {
		const email = byId.get(userId)
		if (!email) continue
		recipients.push({ userId, email })
	}
	return recipients
})

/**
 * Fan out one billing notice to every org billing recipient. Throws when no
 * recipient can be reached so misconfigured orgs fail loudly.
 */
export const sendToOrgBillingRecipients = Effect.fn(
	'org-billing-emails.sendToOrgBillingRecipients',
)(function* (input: {
	db: D1Database
	orgId: string
	sendOne: (recipient: OrgBillingRecipient) => Promise<void>
}): Effect.fn.Return<number, unknown> {
	const recipients = yield* loadOrgBillingRecipientEmails(input.db, input.orgId)
	if (recipients.length === 0) {
		return yield* Effect.fail(
			new Error(
				`No billing recipients with email for org ${input.orgId.trim() || '(empty)'}`,
			),
		)
	}
	for (const recipient of recipients) {
		yield* outbound(
			'org-billing-emails.sendToOrgBillingRecipients.input.sendOne',
			() => input.sendOne(recipient),
			{ timeout: Infinity },
		)
	}
	return recipients.length
})

export const sendSeatChangeEmail = Effect.fn(
	'org-billing-emails.sendSeatChangeEmail',
)(function* (input: {
	env: Env
	db: D1Database
	orgId: string
	slug: string
	previousQuantity: number
	nextQuantity: number
}): Effect.fn.Return<number, unknown> {
	const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
	if (!emailConfig) return 0
	const subject = `Organization @${input.slug} seat count changed`
	const line = `Organization @${input.slug} seat count changed from ${input.previousQuantity} to ${input.nextQuantity}.`
	const billingUrl = new URL(
		`/@${input.slug}/-/billing`,
		emailConfig.appBaseUrl,
	).toString()
	const text = `${line}\n\nManage billing: ${billingUrl}`
	const html = `<p>${escapeHtml(line)}</p><p><a href="${escapeHtml(billingUrl)}">Manage billing</a></p>`

	return yield* sendToOrgBillingRecipients({
		db: input.db,
		orgId: input.orgId,
		sendOne: (target) =>
			runEdge(
				Effect.fn('org-billing-emails.sendOne')(function* (
					recipient: typeof target,
				) {
					const sendResult = yield* legacy(
						'org-billing-emails.sendOne.sendGatedTransactionalEmail',
						() =>
							sendGatedTransactionalEmail({
								db: input.db,
								config: {
									accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
									apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
									apiToken: input.env.CLOUDFLARE_API_TOKEN,
								},
								category: 'essential',
								kind: 'org_billing',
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
						console.warn('org-seat-change-email-skipped', {
							orgId: input.orgId,
							userId: recipient.userId,
							reason: sendResult.error ?? 'unconfigured',
						})
					}
				})(target),
			),
	})
})
