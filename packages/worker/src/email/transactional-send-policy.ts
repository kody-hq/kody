/**
 * Gate for platform transactional mail (kody@ / system domain).
 *
 * - Essential mail always attempts the send, subject only to per-recipient
 *   cooldown after a final (or deferred blocklist) failure.
 * - Holdable mail is also skipped when the recipient's MX provider is
 *   currently rejecting kody.codes (observed from delivery events, with a
 *   static MX seed as fallback).
 */

import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { sendCloudflareEmail } from '#app/email/cloudflare-email.ts'
import type { OutboundEmail } from '@kody-internal/shared/outbound-email.ts'
import {
	assertEmailRecipientSendable,
	emailRecipientCooldownBlockedMessage,
} from './recipient-cooldown.ts'
import {
	emailProviderHoldMessage,
	findActiveRejectingProviderForRecipient,
} from './rejecting-providers.ts'
import {
	loadRecipientSuppression,
	recipientSuppressedMessage,
} from './recipient-suppression.ts'
import { recordSystemEmailSends } from './system-email-sends.ts'
import {
	transactionalPasswordResetConfirmedKind,
	transactionalPasswordResetKind,
} from './verification-delivery.ts'

export const transactionalEmailCategories = ['essential', 'holdable'] as const
export type TransactionalEmailCategory =
	(typeof transactionalEmailCategories)[number]

export const essentialTransactionalEmailKinds = [
	'email_verification',
	'founder_welcome',
	'email_change',
	'email_changed',
	'account_device_sign_in',
	'email_destination_verification',
	'email_claim_release',
	'password_reset',
	'password_reset_confirmed',
	'billing_success',
	'payment_failed',
	'past_due',
	'credits_auto_refilled',
	'credits_monthly_cap',
	'credits_low_balance',
	'org_billing',
	'org_budget_hit',
	'platform_feedback_acknowledgement',
	'platform_feedback_outcome',
	'package_owner_notice',
] as const

export const holdableTransactionalEmailKinds = [
	'connect_agent',
	'advocate_referral',
	'keep_package',
	'second_agent',
	'cooling_home',
	'entitlement_warning',
	'error_rate',
	'package_owner_error_spike',
	'job_auto_disabled',
	'custom_domain_status',
	'publish_held_for_approval',
] as const

export type EssentialTransactionalEmailKind =
	(typeof essentialTransactionalEmailKinds)[number]
export type HoldableTransactionalEmailKind =
	(typeof holdableTransactionalEmailKinds)[number]
export type TransactionalEmailKind =
	| EssentialTransactionalEmailKind
	| HoldableTransactionalEmailKind

const essentialKindSet = new Set<string>(essentialTransactionalEmailKinds)
const holdableKindSet = new Set<string>(holdableTransactionalEmailKinds)

export function categoryForTransactionalEmailKind(
	kind: string,
): TransactionalEmailCategory {
	if (essentialKindSet.has(kind)) return 'essential'
	if (holdableKindSet.has(kind)) return 'holdable'
	// Unknown kinds fail closed as holdable so a new campaign cannot bypass
	// the provider hold by accident.
	return 'holdable'
}

export type TransactionalSendHoldCode =
	| 'recipient_cooldown'
	| 'provider_hold'
	| 'recipient_hard_bounce'
	| 'recipient_suppressed'

export type TransactionalSendGateResult =
	| { allowed: true }
	| {
			allowed: false
			code: TransactionalSendHoldCode
			message: string
			providerKey?: string
			cooldownUntil?: string
	  }

function isPasswordResetKind(kind: string | undefined) {
	return (
		kind === transactionalPasswordResetKind ||
		kind === transactionalPasswordResetConfirmedKind
	)
}

export const gateTransactionalSend = Effect.fn(
	'transactional-send-policy.gateTransactionalSend',
)(function* (input: {
	db: D1Database
	recipient: string
	category: TransactionalEmailCategory
	kind?: string
	now?: Date
	fetchImpl?: typeof fetch
}) {
	// Fail open when policy tables are missing or the lookup errors: a broken
	// gate must not take down essential or holdable transactional mail.
	return yield* Effect.gen(function* () {
		const suppression = yield* loadRecipientSuppression({
			db: input.db,
			recipient: input.recipient,
		})
		if (suppression?.scope === 'all') {
			return {
				allowed: false,
				code: 'recipient_suppressed',
				message: recipientSuppressedMessage,
			} satisfies TransactionalSendGateResult
		}
		// Signup verification reads the same row through the verification
		// send block (verification-email-cap.ts), which returns its own 409.
		if (
			suppression?.scope === 'verification' &&
			isPasswordResetKind(input.kind)
		) {
			return {
				allowed: false,
				code: 'recipient_hard_bounce',
				message:
					'Password reset email was not sent because this address previously hard-bounced.',
			} satisfies TransactionalSendGateResult
		}

		const cooldown = yield* assertEmailRecipientSendable({
			db: input.db,
			recipient: input.recipient,
			now: input.now,
		})
		if (!cooldown.ok) {
			return {
				allowed: false,
				code: 'recipient_cooldown',
				message: cooldown.message,
				cooldownUntil: cooldown.cooldownUntil,
			} satisfies TransactionalSendGateResult
		}

		if (input.category === 'essential') {
			return { allowed: true } satisfies TransactionalSendGateResult
		}

		const rejectingProvider = yield* findActiveRejectingProviderForRecipient({
			db: input.db,
			recipient: input.recipient,
			now: input.now,
			fetchImpl: input.fetchImpl,
		})
		if (rejectingProvider) {
			return {
				allowed: false,
				code: 'provider_hold',
				message: emailProviderHoldMessage,
				providerKey: rejectingProvider,
			} satisfies TransactionalSendGateResult
		}
		return { allowed: true } satisfies TransactionalSendGateResult
	})
		.pipe(Effect.catchDefect((defect) => Effect.fail(defect)))
		.pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					const message = error instanceof Error ? error.message : String(error)
					// Pre-migration schemas, stripped test doubles, and missing `.first`
					// stubs must not take down mail. Unexpected errors still warn.
					if (
						error instanceof TypeError ||
						/no such table/i.test(message) ||
						/\.first is not a function/i.test(message)
					) {
						return { allowed: true } satisfies TransactionalSendGateResult
					}
					console.warn('transactional-send-gate-failed', error)
					return { allowed: true } satisfies TransactionalSendGateResult
				}),
			),
		)
})

type CloudflareConfig = {
	accountId?: string
	apiBaseUrl?: string
	apiToken?: string
}

export type GatedTransactionalSendResult =
	| Awaited<ReturnType<typeof sendCloudflareEmail>>
	| {
			ok: false
			skipped: true
			hold: true
			error: string
			code: TransactionalSendHoldCode
			providerKey?: string
			cooldownUntil?: string
	  }

/**
 * Run the transactional send gate for every recipient, then Cloudflare Email
 * Sending. One held recipient holds the whole message. Hold and cooldown
 * outcomes look like a skipped send so callers that already treat
 * `ok: false` as non-throwing keep working.
 */
export const sendGatedTransactionalEmail = Effect.fn(
	'transactional-send-policy.sendGatedTransactionalEmail',
)(function* (input: {
	db: D1Database
	config: CloudflareConfig
	category: TransactionalEmailCategory
	kind: string
	message: Omit<
		OutboundEmail,
		'replyTo' | 'headers' | 'attachments' | 'fromName'
	> &
		Partial<
			Pick<OutboundEmail, 'replyTo' | 'headers' | 'attachments' | 'fromName'>
		>
	now?: Date
	fetchImpl?: typeof fetch
}) {
	const recipients = (
		Array.isArray(input.message.to) ? input.message.to : [input.message.to]
	).filter(Boolean)
	if (recipients.length === 0) {
		return {
			ok: false,
			error: 'Transactional email requires a recipient.',
		} satisfies GatedTransactionalSendResult
	}

	for (const recipient of recipients) {
		const gate = yield* gateTransactionalSend({
			db: input.db,
			recipient,
			category: input.category,
			kind: input.kind,
			now: input.now,
			fetchImpl: input.fetchImpl,
		})
		if (gate.allowed) continue
		console.info('transactional-email-held', {
			kind: input.kind,
			code: gate.code,
			providerKey: gate.providerKey ?? null,
		})
		return {
			ok: false,
			skipped: true,
			hold: true,
			error: gate.message,
			code: gate.code,
			providerKey: gate.providerKey,
			cooldownUntil: gate.cooldownUntil,
		} satisfies GatedTransactionalSendResult
	}

	const result = yield* legacy(
		'transactional-send-policy.sendGatedTransactionalEmail.sendCloudflareEmail',
		() => sendCloudflareEmail(input.config, input.message),
	)
	if (result.ok) {
		yield* recordSystemEmailSends({
			db: input.db,
			providerMessageId: result.messageId,
			recipients,
			sender: input.message.from,
			kind: input.kind,
			now: input.now,
		})
	}
	return result satisfies GatedTransactionalSendResult
})

export { emailProviderHoldMessage, emailRecipientCooldownBlockedMessage }
