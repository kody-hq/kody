import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outboundCause,
	kv as callKv,
} from '@kody-internal/shared/effect/outbound.ts'
import { shouldRunEmailVerificationStallAlertCron } from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import { joinAppUrl } from '#worker/app-base-url.ts'
import {
	emailVerificationStallAfterMinutes,
	emailVerificationStallCutoffIso,
	emailVerificationStallScanLimit,
	emailVerificationStallSqlConditions,
} from '#worker/identity/email-verification-stall.ts'
import { dispatchUserEmailVerificationStalledSubscriptionEvent } from '#worker/identity/email-verification-stalled-package-subscriptions.ts'
import { buildUserEmailVerificationStalledEvent } from '#worker/identity/email-verification-stalled-subscription-event.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export { shouldRunEmailVerificationStallAlertCron }
export { emailVerificationStallAfterMinutes, emailVerificationStallScanLimit }

export const emailVerificationStallScanCursorKvKey =
	'ops-alert:email-verification-stall:scan-cursor'

/**
 * Hourly scan for signup/verify mail that Cloudflare accepted and then
 * never confirmed. Provider accept is not delivery; SimpleLogin-style
 * silent drops never emit `user.email_verification.failed`. This lane
 * fans `user.email_verification.stalled` once per accepted send.
 *
 * The scan walks the derived stalled set in pages of
 * `emailVerificationStallScanLimit`. A KV watermark (accepted_at +
 * stable_user_id) advances each hour so later sends are not starved
 * behind the oldest unresolved rows. Idempotency still keys one ping
 * per accepted send.
 */

type StallScanCursor = {
	acceptedAt: string
	stableUserId: string
}

type EmailVerificationStallAlertEnv = {
	APP_DB: D1Database
	APP_BASE_URL?: string
	BUNDLE_ARTIFACTS_KV?: KVNamespace
}

type StalledVerificationRow = {
	username: string
	email: string
	stable_user_id: string | null
	email_verification_delivery_at: string
}

export type EmailVerificationStallAlertResult = {
	scanned: number
	notified: number
	failed: number
}

export const checkEmailVerificationStallsAndNotify = Effect.fn(
	'email-verification-stall-alerts.checkEmailVerificationStallsAndNotify',
)(function* (input: {
	env: EmailVerificationStallAlertEnv
	now?: Date
	stallAfterMinutes?: number
	scanLimit?: number
}): Effect.fn.Return<EmailVerificationStallAlertResult, unknown> {
	const now = input.now ?? (yield* DateTime.nowAsDate)
	const stallAfterMinutes =
		input.stallAfterMinutes ?? emailVerificationStallAfterMinutes
	const scanLimit = input.scanLimit ?? emailVerificationStallScanLimit
	const cutoff = emailVerificationStallCutoffIso(now, stallAfterMinutes)
	const cursor = yield* readStallScanCursor(input.env.BUNDLE_ARTIFACTS_KV)
	const stalled = yield* listStalledVerificationPage({
		db: input.env.APP_DB,
		cutoff,
		scanLimit,
		cursor,
	})
	yield* writeStallScanCursor(
		input.env.BUNDLE_ARTIFACTS_KV,
		stalled.at(-1) ?? null,
	)
	let notified = 0
	let failed = 0
	const observedAt = now.toISOString()
	for (const row of stalled) {
		const stableUserId = row.stable_user_id?.trim() ?? ''
		const adminUsersPath = stableUserId
			? `/admin/users/${stableUserId}`
			: '/admin/users'
		yield* Effect.gen(function* () {
			yield* legacy(
				'email-verification-stall-alerts.dispatchUserEmailVerificationStalledSubscriptionEvent',
				() =>
					dispatchUserEmailVerificationStalledSubscriptionEvent({
						env: input.env as Pick<
							Env,
							'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'
						>,
						event: buildUserEmailVerificationStalledEvent({
							user: {
								id: stableUserId || row.username,
								username: row.username,
								email: row.email,
							},
							acceptedAt: row.email_verification_delivery_at,
							stallAfterMinutes,
							adminUserUrl: joinAppUrl({
								env: input.env,
								path: adminUsersPath,
							}),
							occurredAt: observedAt,
						}),
					}),
			)
			notified += 1
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.sync(() => {
					const error = Cause.squash(caughtCause)

					failed += 1
					console.warn('email-verification-stall-alert-failed', {
						username: row.username,
						error,
					})
				}),
			),
		)
	}
	return { scanned: stalled.length, notified, failed }
})

const listStalledVerificationPage = Effect.fn(
	'email-verification-stall-alerts.listStalledVerificationPage',
)(function* (input: {
	db: D1Database
	cutoff: string
	scanLimit: number
	cursor: StallScanCursor | null
}) {
	const afterCursor = yield* queryStalledVerificationRows({
		...input,
		cursor: input.cursor,
	})
	if (afterCursor.length > 0 || !input.cursor) return afterCursor
	return yield* queryStalledVerificationRows({
		...input,
		cursor: null,
	})
})

const queryStalledVerificationRows = Effect.fn(
	'email-verification-stall-alerts.queryStalledVerificationRows',
)(function* (input: {
	db: D1Database
	cutoff: string
	scanLimit: number
	cursor: StallScanCursor | null
}) {
	const stallClause = emailVerificationStallSqlConditions().join('\n			AND ')
	const { cursor } = input
	if (!cursor) {
		const rows = yield* d1('email-verification-stall-alerts.all', () =>
			input.db
				.prepare(
					`SELECT username, email, stable_user_id, email_verification_delivery_at
				FROM users
				WHERE ${stallClause}${andLiveDeletedAtSql()}
				ORDER BY email_verification_delivery_at ASC, COALESCE(stable_user_id, '') ASC
				LIMIT ?`,
				)
				.bind(input.cutoff, input.scanLimit)
				.all<StalledVerificationRow>(),
		).pipe(Effect.mapError(outboundCause))
		return rows.results ?? []
	}
	const rows = yield* d1('email-verification-stall-alerts.all', () =>
		input.db
			.prepare(
				`SELECT username, email, stable_user_id, email_verification_delivery_at
			FROM users
			WHERE ${stallClause}${andLiveDeletedAtSql()}
				AND (
					email_verification_delivery_at > ?
					OR (
						email_verification_delivery_at = ?
						AND COALESCE(stable_user_id, '') > ?
					)
				)
			ORDER BY email_verification_delivery_at ASC, COALESCE(stable_user_id, '') ASC
			LIMIT ?`,
			)
			.bind(
				input.cutoff,
				cursor.acceptedAt,
				cursor.acceptedAt,
				cursor.stableUserId,
				input.scanLimit,
			)
			.all<StalledVerificationRow>(),
	).pipe(Effect.mapError(outboundCause))
	return rows.results ?? []
})

const readStallScanCursor = Effect.fn(
	'email-verification-stall-alerts.readStallScanCursor',
)(function* (kv?: KVNamespace) {
	if (!kv) return null
	const raw = yield* callKv('email-verification-stall-alerts.get', () =>
		kv.get(emailVerificationStallScanCursorKvKey),
	).pipe(Effect.mapError(outboundCause))
	if (!raw) return null
	return yield* Effect.sync(() => {
		const parsed = JSON.parse(raw) as Partial<StallScanCursor>
		const acceptedAt = parsed.acceptedAt?.trim() ?? ''
		const stableUserId = parsed.stableUserId?.trim() ?? ''
		if (!acceptedAt) return null
		return { acceptedAt, stableUserId }
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})

const writeStallScanCursor = Effect.fn(
	'email-verification-stall-alerts.writeStallScanCursor',
)(function* (kv: KVNamespace | undefined, row: StalledVerificationRow | null) {
	if (!kv || !row) return
	yield* callKv('email-verification-stall-alerts.put', () =>
		kv.put(
			emailVerificationStallScanCursorKvKey,
			JSON.stringify({
				acceptedAt: row.email_verification_delivery_at,
				stableUserId: row.stable_user_id?.trim() ?? '',
			} satisfies StallScanCursor),
		),
	).pipe(Effect.mapError(outboundCause))
})
