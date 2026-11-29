import * as Effect from 'effect/Effect'
import {
	OutboundCallError,
	d1,
	kv as callKv,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type PlatformFeedbackSubmitterMailTarget = {
	email: string
	emailVerifiedAt?: string | null
	suspendedAt: string | null
	emailOutboundPausedAt: string | null
}

export const platformFeedbackSubmitterUnreachableReasons = [
	'account_not_found',
	'no_email',
	'account_suspended',
	'email_outbound_paused',
] as const

export type PlatformFeedbackSubmitterUnreachableReason =
	(typeof platformFeedbackSubmitterUnreachableReasons)[number]

/** Whether Kody can mail the submitter, without the address itself. */
export type PlatformFeedbackSubmitterContact = {
	reachable: boolean
	emailVerified: boolean
	unreachableReason: PlatformFeedbackSubmitterUnreachableReason | null
}

export const readPlatformFeedbackSubmitterMailTarget = Effect.fn(
	'platform-feedback.submitter-mail.readPlatformFeedbackSubmitterMailTarget',
)(function* (input: { db: D1Database; stableUserId: string }) {
	const stableUserId = input.stableUserId.trim()
	if (!stableUserId) return null
	const row = yield* d1(
		'platform-feedback.submitter-mail.readPlatformFeedbackSubmitterMailTarget.first',
		() =>
			input.db
				.prepare(
					`SELECT u.email, u.suspended_at, o.email_outbound_paused_at
			 FROM users u
			 LEFT JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)${andLiveDeletedAtSql('o')}
			 WHERE u.stable_user_id = ?${andLiveDeletedAtSql('u')}`,
				)
				.bind(stableUserId)
				.first<{
					email: string | null
					suspended_at: string | null
					email_outbound_paused_at: string | null
				}>(),
	)
	if (!row) return null
	return {
		email: row.email?.trim() ?? '',
		suspendedAt: row.suspended_at,
		emailOutboundPausedAt: row.email_outbound_paused_at,
	} satisfies PlatformFeedbackSubmitterMailTarget | null
})

export function isPlatformFeedbackSubmitterMailable(
	submitter: PlatformFeedbackSubmitterMailTarget | null,
): submitter is PlatformFeedbackSubmitterMailTarget & { email: string } {
	return Boolean(
		submitter?.email &&
		!submitter.suspendedAt &&
		!submitter.emailOutboundPausedAt,
	)
}

export function describePlatformFeedbackSubmitterContact(
	submitter: PlatformFeedbackSubmitterMailTarget | null,
): PlatformFeedbackSubmitterContact {
	const unreachableReason: PlatformFeedbackSubmitterUnreachableReason | null =
		!submitter
			? 'account_not_found'
			: !submitter.email
				? 'no_email'
				: submitter.suspendedAt
					? 'account_suspended'
					: submitter.emailOutboundPausedAt
						? 'email_outbound_paused'
						: null
	return {
		reachable: unreachableReason === null,
		emailVerified: Boolean(submitter?.email && submitter.emailVerifiedAt),
		unreachableReason,
	}
}

export const readPlatformFeedbackSubmitterContact = Effect.fn(
	'platform-feedback.submitter-mail.readPlatformFeedbackSubmitterContact',
)(function* (input: { db: D1Database; stableUserId: string }) {
	const target = yield* readPlatformFeedbackSubmitterMailTarget(input)
	if (!target?.email) return describePlatformFeedbackSubmitterContact(target)
	const verified = yield* d1(
		'platform-feedback.submitter-mail.readPlatformFeedbackSubmitterContact.first',
		() =>
			input.db
				.prepare(
					`SELECT email_verified_at FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.stableUserId.trim())
				.first<{ email_verified_at: string | null }>(),
	)
	return describePlatformFeedbackSubmitterContact({
		...target,
		emailVerifiedAt: verified?.email_verified_at ?? null,
	})
})

export const releasePlatformFeedbackEmailClaim = Effect.fn(
	'platform-feedback.submitter-mail.releasePlatformFeedbackEmailClaim',
)(function* (kv: KVNamespace, key: string, logTag: string) {
	yield* Effect.gen(function* () {
		yield* callKv(
			'platform-feedback.submitter-mail.releasePlatformFeedbackEmailClaim.delete',
			() => kv.delete(key),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				console.warn(logTag, {
					key,
					error,
				})
			}),
		),
	)
})
