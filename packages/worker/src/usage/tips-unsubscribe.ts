import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { outbound, d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export const tipsUnsubscribePath = '/unsubscribe/tips'
export const tipsUnsubscribeLabel = 'Unsubscribe from tips'
export const tipsUnsubscribeOneClickBody = 'List-Unsubscribe=One-Click'

const tipsUnsubscribePurpose = 'kody-tips-unsubscribe:v1'

export type TipsUnsubscribeClaims = {
	userId: string
}

type StoredTipsUnsubscribePayload = {
	v: 1
	uid: string
}

export function tipsUnsubscribeHeaders(unsubscribeUrl: string) {
	return {
		'List-Unsubscribe': `<${unsubscribeUrl}>`,
		'List-Unsubscribe-Post': tipsUnsubscribeOneClickBody,
	}
}

export function buildTipsUnsubscribeUrl(input: {
	appBaseUrl: string
	token: string
}) {
	const url = new URL(tipsUnsubscribePath, input.appBaseUrl)
	url.searchParams.set('token', input.token)
	return url.toString()
}

export const createTipsUnsubscribeToken = Effect.fn(
	'tips-unsubscribe.createTipsUnsubscribeToken',
)(function* (input: { env: Pick<Env, 'COOKIE_SECRET'>; userId: string }) {
	const userId = input.userId.trim()
	if (userId === '') {
		return yield* Effect.fail(
			new Error('tips unsubscribe token requires a user id'),
		)
	}
	const payload = utf8ToBase64Url(
		JSON.stringify({
			v: 1,
			uid: userId,
		} satisfies StoredTipsUnsubscribePayload),
	)
	const signature = yield* Effect.gen(function* () {
		const resolved0 = yield* getTipsUnsubscribeSigningKey(input.env)
		return yield* outbound(
			'tips-unsubscribe.createTipsUnsubscribeToken.sign',
			() =>
				crypto.subtle.sign(
					'HMAC',
					resolved0,
					signedTipsUnsubscribeMessage(payload),
				),
			{ timeout: Infinity },
		)
	})
	return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`
})

export const verifyTipsUnsubscribeToken = Effect.fn(
	'tips-unsubscribe.verifyTipsUnsubscribeToken',
)(function* (input: {
	env: Pick<Env, 'COOKIE_SECRET'>
	token: string | null | undefined
}): Effect.fn.Return<TipsUnsubscribeClaims | null, unknown> {
	const token = input.token?.trim() ?? ''
	const [payload, signature, ...rest] = token.split('.')
	if (!payload || !signature || rest.length > 0) return null

	let signatureValid = false
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				signatureValid = yield* Effect.gen(function* () {
					const resolved0 = yield* getTipsUnsubscribeSigningKey(input.env)
					return yield* outbound(
						'tips-unsubscribe.verifyTipsUnsubscribeToken.verify',
						() =>
							crypto.subtle.verify(
								'HMAC',
								resolved0,
								base64UrlToBytes(signature),
								signedTipsUnsubscribeMessage(payload),
							),
						{ timeout: Infinity },
					)
				})
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			return null
		}
	}
	if (!signatureValid) return null

	const parsed: unknown = yield* Effect.try(() =>
		JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload))),
	).pipe(Effect.orElseSucceed(() => null))
	if (!isStoredTipsUnsubscribePayload(parsed)) return null
	return { userId: parsed.uid }
})

export const mintTipsUnsubscribeUrl = Effect.fn(
	'tips-unsubscribe.mintTipsUnsubscribeUrl',
)(function* (input: {
	env: Pick<Env, 'COOKIE_SECRET'>
	appBaseUrl: string
	userId: string
}) {
	const token = yield* createTipsUnsubscribeToken({
		env: input.env,
		userId: input.userId,
	})
	return buildTipsUnsubscribeUrl({
		appBaseUrl: input.appBaseUrl,
		token,
	})
})

export const isTipsEmailsOptedOut = Effect.fn(
	'tips-unsubscribe.isTipsEmailsOptedOut',
)(function* (input: { db: D1Database; userId: string }) {
	const row = yield* d1('tips-unsubscribe.isTipsEmailsOptedOut.first', () =>
		input.db
			.prepare(
				`SELECT opted_out_at
			 FROM user_tips_email_opt_outs
			 WHERE user_id = ?`,
			)
			.bind(input.userId)
			.first<{ opted_out_at: string | null }>(),
	)
	return row?.opted_out_at != null
})

export const optOutTipsEmails = Effect.fn('tips-unsubscribe.optOutTipsEmails')(
	function* (input: {
		db: D1Database
		userId: string
		now?: Date
	}): Effect.fn.Return<
		{ optedOut: boolean; alreadyOptedOut: boolean },
		unknown
	> {
		const nowIso = (
			input.now ?? new Date(yield* Clock.currentTimeMillis)
		).toISOString()
		const user = yield* d1('tips-unsubscribe.optOutTipsEmails.first', () =>
			input.db
				.prepare(
					`SELECT stable_user_id
			 FROM users
			 WHERE stable_user_id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId)
				.first<{ stable_user_id: string }>(),
		)
		if (!user) return { optedOut: false, alreadyOptedOut: false }
		const existing = yield* d1('tips-unsubscribe.optOutTipsEmails.first', () =>
			input.db
				.prepare(
					`SELECT opted_out_at
			 FROM user_tips_email_opt_outs
			 WHERE user_id = ?`,
				)
				.bind(input.userId)
				.first<{ opted_out_at: string | null }>(),
		)
		if (existing?.opted_out_at != null) {
			return { optedOut: true, alreadyOptedOut: true }
		}
		const updated = yield* d1('tips-unsubscribe.optOutTipsEmails.run', () =>
			input.db
				.prepare(
					`INSERT OR IGNORE INTO user_tips_email_opt_outs (user_id, opted_out_at)
			 VALUES (?, ?)`,
				)
				.bind(input.userId, nowIso)
				.run(),
		)
		if ((updated.meta.changes ?? 0) === 0) {
			return { optedOut: true, alreadyOptedOut: true }
		}
		return {
			optedOut: true,
			alreadyOptedOut: false,
		}
	},
)

function isStoredTipsUnsubscribePayload(
	value: unknown,
): value is StoredTipsUnsubscribePayload {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 1 && typeof record.uid === 'string' && record.uid.trim() !== ''
	)
}

const getTipsUnsubscribeSigningKey = Effect.fn(
	'tips-unsubscribe.getTipsUnsubscribeSigningKey',
)(function* (env: Pick<Env, 'COOKIE_SECRET'>) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		return yield* Effect.fail(
			new Error('Missing COOKIE_SECRET for Kody tips unsubscribe signing.'),
		)
	}
	return yield* outbound(
		'tips-unsubscribe.getTipsUnsubscribeSigningKey.importKey',
		() =>
			crypto.subtle.importKey(
				'raw',
				new TextEncoder().encode(secret),
				{ name: 'HMAC', hash: 'SHA-256' },
				false,
				['sign', 'verify'],
			),
		{ timeout: Infinity },
	)
})

function signedTipsUnsubscribeMessage(payload: string) {
	return new TextEncoder().encode(`${tipsUnsubscribePurpose}.${payload}`)
}
