// effect-edge: Promise callback for a framework or external API
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as DateTime from 'effect/DateTime'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { createCookie } from 'remix/cookie'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

/**
 * Short-lived signed cookie held by a person who proved the sign-in for an
 * account they deleted. It only opens the restore page and its three
 * actions (restore, sign out, start a new account). It never grants a
 * session; the account stays deleted until they choose to restore it.
 */
const accountRecoveryMaxAgeSeconds = 60 * 15

export type AccountRecoveryProof = 'password' | 'provider' | 'passkey'

export type AccountRecoverySession = {
	stableUserId: string
	/** The `deleted_at` the proof was issued against; a new deletion voids it. */
	deletedAt: string
	proof: AccountRecoveryProof
	/** "Keep me signed in" from the sign-in that proved the account. */
	rememberMe: boolean
	csrf: string
	issuedAt: number
}

type StoredAccountRecoverySession = AccountRecoverySession & { v: 1 }

const recoveryCookies = isolateMemoByKey((secret: string) => {
	return runEdge(
		Effect.gen(function* () {
			return yield* Effect.succeed(
				createCookie('kody_account_recovery', {
					httpOnly: true,
					sameSite: 'Lax',
					path: '/',
					maxAge: accountRecoveryMaxAgeSeconds,
					secrets: [secret],
				}),
			)
		}),
	)
})

function recoveryCookie(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for account recovery signing.')
	}
	return recoveryCookies(secret)
}

function isStoredAccountRecoverySession(
	value: unknown,
): value is StoredAccountRecoverySession {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 1 &&
		typeof record.stableUserId === 'string' &&
		record.stableUserId.length > 0 &&
		typeof record.deletedAt === 'string' &&
		record.deletedAt.length > 0 &&
		(record.proof === 'password' ||
			record.proof === 'provider' ||
			record.proof === 'passkey') &&
		typeof record.rememberMe === 'boolean' &&
		typeof record.csrf === 'string' &&
		record.csrf.length > 0 &&
		typeof record.issuedAt === 'number' &&
		Number.isFinite(record.issuedAt)
	)
}

export const createAccountRecoveryCookie = Effect.fn(
	'account-recovery-session.createAccountRecoveryCookie',
)(function* (
	secret: string,
	input: {
		stableUserId: string
		deletedAt: string
		proof: AccountRecoveryProof
		rememberMe: boolean
	},
	secure: boolean,
	now: Date = DateTime.toDate(DateTime.nowUnsafe()),
) {
	const stored: StoredAccountRecoverySession = {
		v: 1,
		stableUserId: input.stableUserId,
		deletedAt: input.deletedAt,
		proof: input.proof,
		rememberMe: input.rememberMe,
		csrf: crypto.randomUUID(),
		issuedAt: now.getTime(),
	}
	const cookie = yield* legacy('account-recovery-session.recoveryCookie', () =>
		recoveryCookie(secret),
	)
	return yield* outbound(
		'account-recovery-session.serialize',
		() => cookie.serialize(JSON.stringify(stored), { secure }),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
})

export const destroyAccountRecoveryCookie = Effect.fn(
	'account-recovery-session.destroyAccountRecoveryCookie',
)(function* (secret: string, secure: boolean) {
	const cookie = yield* legacy('account-recovery-session.recoveryCookie', () =>
		recoveryCookie(secret),
	)
	return yield* outbound(
		'account-recovery-session.serialize',
		() => cookie.serialize('', { secure, maxAge: 0, expires: new Date(0) }),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
})

export const readAccountRecoverySession = Effect.fn(
	'account-recovery-session.readAccountRecoverySession',
)(function* (
	secret: string,
	request: Request,
	now: Date = DateTime.toDate(DateTime.nowUnsafe()),
): Effect.fn.Return<AccountRecoverySession | null, unknown> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null
	const cookie = yield* legacy('account-recovery-session.recoveryCookie', () =>
		recoveryCookie(secret),
	)
	const stored = yield* outbound(
		'account-recovery-session.parse',
		() => cookie.parse(cookieHeader),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
	if (!stored || typeof stored !== 'string') return null
	return yield* Effect.sync(() => {
		const parsed: unknown = JSON.parse(stored)
		if (!isStoredAccountRecoverySession(parsed)) return null
		const ageMs = now.getTime() - parsed.issuedAt
		if (ageMs < 0 || ageMs > accountRecoveryMaxAgeSeconds * 1000) return null
		return {
			stableUserId: parsed.stableUserId,
			deletedAt: parsed.deletedAt,
			proof: parsed.proof,
			rememberMe: parsed.rememberMe,
			csrf: parsed.csrf,
			issuedAt: parsed.issuedAt,
		}
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})
