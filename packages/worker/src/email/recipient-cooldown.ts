/**
 * Per-recipient send cooldowns after terminal delivery failures.
 *
 * Blocklist / DBL / "blacklisted" rejections (including deferred 4xx that end
 * in a final failure) use class `sender_block` with a longer cooldown so we
 * stop hammering providers that are rejecting kody.codes. Other terminal
 * failures get a shorter cooldown.
 */

import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import { normalizeEmailAddress } from './address.ts'
import { classifyVerificationDeliveryFailure } from './verification-delivery.ts'
import type { EmailDeliveryStatus } from './types.ts'
import {
	isEmailVerificationDeliveryStatus,
	type EmailVerificationDeliveryClass,
	type EmailVerificationDeliveryStatus,
} from '#universal/email-verification-delivery.ts'

export const emailRecipientSenderBlockCooldownMs = 24 * 60 * 60 * 1000
export const emailRecipientOtherFailureCooldownMs = 60 * 60 * 1000

export const emailRecipientCooldownBlockedMessage =
	'Your mail provider is blocking our domain right now, try another address.'

export type EmailRecipientCooldown = {
	recipient: string
	class: EmailVerificationDeliveryClass
	reason: string | null
	cooldownUntil: string
	lastFailureAt: string
	failureCount: number
}

function cooldownMsForClass(deliveryClass: EmailVerificationDeliveryClass) {
	return deliveryClass === 'sender_block'
		? emailRecipientSenderBlockCooldownMs
		: emailRecipientOtherFailureCooldownMs
}

export function isTerminalDeliveryFailureStatus(
	status: string,
): status is EmailVerificationDeliveryStatus {
	return (
		isEmailVerificationDeliveryStatus(status) &&
		(status === 'bounced' ||
			status === 'failed' ||
			status === 'rejected' ||
			status === 'complained')
	)
}

/**
 * Classify a provider lifecycle update for recipient cooldown. Deferred
 * events with a blocklist SMTP response count as `sender_block` so we stop
 * resending while Cloudflare is still retrying the same 4xx.
 */
export function classifyRecipientDeliveryFailure(input: {
	status: EmailDeliveryStatus | EmailVerificationDeliveryStatus
	smtpResponse?: string | null
	smtpEnhancedStatusCode?: string | null
}): EmailVerificationDeliveryClass | null {
	if (input.status === 'deferred') {
		const deferredClass = classifyVerificationDeliveryFailure({
			status: 'failed',
			smtpResponse: input.smtpResponse,
			smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
		})
		return deferredClass === 'sender_block' ? 'sender_block' : null
	}
	return classifyVerificationDeliveryFailure(input)
}

export const loadEmailRecipientCooldown = Effect.fn(
	'recipient-cooldown.loadEmailRecipientCooldown',
)(function* (input: { db: D1Database; recipient: string; now?: Date }) {
	const recipient = normalizeEmailAddress(input.recipient)
	if (!recipient) return null satisfies EmailRecipientCooldown | null
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const row = yield* d1(
		'recipient-cooldown.loadEmailRecipientCooldown.first',
		() =>
			input.db
				.prepare(
					`SELECT recipient, class, reason, cooldown_until, last_failure_at, failure_count
			 FROM email_recipient_cooldowns
			 WHERE recipient = ?`,
				)
				.bind(recipient)
				.first<{
					recipient: string
					class: string
					reason: string | null
					cooldown_until: string
					last_failure_at: string
					failure_count: number
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null satisfies EmailRecipientCooldown | null
	const untilMs = Date.parse(row.cooldown_until)
	if (!Number.isFinite(untilMs) || untilMs <= now.getTime()) {
		return null satisfies EmailRecipientCooldown | null
	}
	if (row.class !== 'sender_block' && row.class !== 'other')
		return null satisfies EmailRecipientCooldown | null
	return {
		recipient: row.recipient,
		class: row.class,
		reason: row.reason,
		cooldownUntil: row.cooldown_until,
		lastFailureAt: row.last_failure_at,
		failureCount: row.failure_count,
	} satisfies EmailRecipientCooldown | null
})

export const assertEmailRecipientSendable = Effect.fn(
	'recipient-cooldown.assertEmailRecipientSendable',
)(function* (input: { db: D1Database; recipient: string; now?: Date }) {
	const active = yield* loadEmailRecipientCooldown(input)
	if (!active)
		return { ok: true } satisfies
			| { ok: true }
			| {
					ok: false
					code: 'recipient_cooldown'
					class: EmailVerificationDeliveryClass
					message: string
					cooldownUntil: string
			  }
	return {
		ok: false,
		code: 'recipient_cooldown',
		class: active.class,
		message:
			active.class === 'sender_block'
				? emailRecipientCooldownBlockedMessage
				: 'Delivery to this address recently failed. Wait before sending again, or try another address.',
		cooldownUntil: active.cooldownUntil,
	} satisfies
		| { ok: true }
		| {
				ok: false
				code: 'recipient_cooldown'
				class: EmailVerificationDeliveryClass
				message: string
				cooldownUntil: string
		  }
})

/** Extra SQL condition (and its binds) a guarded write must satisfy. */
export type EmailPolicyWriteGuard = { sql: string; binds: Array<unknown> }

type EmailRecipientCooldownInput = {
	db: D1Database
	recipient: string
	status: EmailDeliveryStatus | EmailVerificationDeliveryStatus
	smtpResponse?: string | null
	smtpEnhancedStatusCode?: string | null
	now?: Date
}

/**
 * Builds the cooldown upsert without running it, so a caller can commit it
 * in one batch with its own bookkeeping. With `onlyIf`, the row is written
 * only when that condition holds at commit time.
 */
export const prepareEmailRecipientCooldownUpsert = Effect.fn(
	'recipient-cooldown.prepareEmailRecipientCooldownUpsert',
)(function* (
	input: EmailRecipientCooldownInput & { onlyIf?: EmailPolicyWriteGuard },
) {
	const recipient = normalizeEmailAddress(input.recipient)
	if (!recipient) return null
	const deliveryClass = classifyRecipientDeliveryFailure({
		status: input.status,
		smtpResponse: input.smtpResponse,
		smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
	})
	if (!deliveryClass) return null
	if (
		input.status !== 'deferred' &&
		!isTerminalDeliveryFailureStatus(input.status)
	) {
		return null
	}
	// Deferred only records when it is a sender block; other deferrals retry.
	if (input.status === 'deferred' && deliveryClass !== 'sender_block') {
		return null
	}

	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const nowIso = now.toISOString()
	const cooldownUntil = new Date(
		now.getTime() + cooldownMsForClass(deliveryClass),
	).toISOString()
	const reason = truncateReason(
		input.smtpResponse ?? input.smtpEnhancedStatusCode ?? null,
	)

	const statement = input.db
		.prepare(
			`INSERT INTO email_recipient_cooldowns (
				recipient, class, reason, cooldown_until, last_failure_at,
				failure_count, created_at, updated_at
			 ) SELECT ?, ?, ?, ?, ?, 1, ?, ? WHERE ${input.onlyIf?.sql ?? '1'}
			 ON CONFLICT(recipient) DO UPDATE SET
				class = excluded.class,
				reason = excluded.reason,
				cooldown_until = CASE
					WHEN excluded.cooldown_until > email_recipient_cooldowns.cooldown_until
					THEN excluded.cooldown_until
					ELSE email_recipient_cooldowns.cooldown_until
				END,
				last_failure_at = excluded.last_failure_at,
				failure_count = email_recipient_cooldowns.failure_count + 1,
				updated_at = excluded.updated_at`,
		)
		.bind(
			recipient,
			deliveryClass,
			reason,
			cooldownUntil,
			nowIso,
			nowIso,
			nowIso,
			...(input.onlyIf?.binds ?? []),
		)

	return {
		statement,
		cooldown: {
			recipient,
			class: deliveryClass,
			reason,
			cooldownUntil,
			lastFailureAt: nowIso,
			failureCount: 1,
		},
	}
})

export const recordEmailRecipientCooldown = Effect.fn(
	'recipient-cooldown.recordEmailRecipientCooldown',
)(function* (input: EmailRecipientCooldownInput) {
	const prepared = yield* prepareEmailRecipientCooldownUpsert(input)
	if (!prepared) return null satisfies EmailRecipientCooldown | null
	yield* d1('recipient-cooldown.recordEmailRecipientCooldown.run', () =>
		prepared.statement.run(),
	).pipe(Effect.mapError(outboundCause))
	return prepared.cooldown satisfies EmailRecipientCooldown | null
})

export const clearEmailRecipientCooldown = Effect.fn(
	'recipient-cooldown.clearEmailRecipientCooldown',
)(function* (input: { db: D1Database; recipient: string }) {
	const recipient = normalizeEmailAddress(input.recipient)
	if (!recipient) return
	yield* d1('recipient-cooldown.clearEmailRecipientCooldown.run', () =>
		input.db
			.prepare(`DELETE FROM email_recipient_cooldowns WHERE recipient = ?`)
			.bind(recipient)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

function truncateReason(value: string | null) {
	if (!value) return null
	const trimmed = value.trim()
	if (!trimmed) return null
	return trimmed.length > 500 ? trimmed.slice(0, 500) : trimmed
}
