import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { createCookie } from 'remix/cookie'
import { parsePersonId } from '@kody-internal/shared/owner-person-ids.ts'

/**
 * Short-lived signed cookie that parks a password- or passkey-verified login
 * while the second factor is outstanding. The real `kody_session` cookie is
 * only issued after the TOTP code passes, so a stolen pending cookie never
 * grants access on its own.
 */
const pendingSessionMaxAgeSeconds = 60 * 10

export type PendingTwoFactorSession = {
	stableUserId: string
	email: string
	rememberMe: boolean
}

type StoredPendingTwoFactorSession = PendingTwoFactorSession & {
	v: 2
}

let pendingCookie: ReturnType<typeof createCookie> | null = null
let pendingSecret: string | null = null

export function setVerifySessionSecret(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for verification session signing.')
	}

	if (pendingCookie && pendingSecret === secret) {
		return
	}

	pendingSecret = secret
	pendingCookie = createCookie('kody_verify', {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: pendingSessionMaxAgeSeconds,
		secrets: [secret],
	})
}

function getPendingCookie() {
	if (!pendingCookie) {
		throw new Error(
			'Verification cookie not configured. Call setVerifySessionSecret.',
		)
	}

	return pendingCookie
}

function isPendingTwoFactorSession(
	value: unknown,
): value is StoredPendingTwoFactorSession {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 2 &&
		parsePersonId(record.stableUserId) !== null &&
		typeof record.email === 'string' &&
		record.email.length > 0 &&
		typeof record.rememberMe === 'boolean'
	)
}

export const createVerifySessionCookie = Effect.fn(
	'verify-session.createVerifySessionCookie',
)(function* (session: PendingTwoFactorSession, secure: boolean) {
	return yield* outbound(
		'verify-session.createVerifySessionCookie.serialize',
		() =>
			getPendingCookie().serialize(
				JSON.stringify({
					...session,
					v: 2,
				} satisfies StoredPendingTwoFactorSession),
				{ secure },
			),
		{ timeout: '10 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

export const destroyVerifySessionCookie = Effect.fn(
	'verify-session.destroyVerifySessionCookie',
)(function* (secure: boolean) {
	return yield* outbound(
		'verify-session.destroyVerifySessionCookie.serialize',
		() =>
			getPendingCookie().serialize('', {
				secure,
				maxAge: 0,
				expires: new Date(0),
			}),
		{ timeout: '10 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

export const readVerifySession = Effect.fn('verify-session.readVerifySession')(
	function* (
		request: Request,
	): Effect.fn.Return<PendingTwoFactorSession | null, unknown> {
		const cookieHeader = request.headers.get('Cookie')
		if (!cookieHeader) return null

		const stored = yield* outbound(
			'verify-session.readVerifySession.parse',
			() => getPendingCookie().parse(cookieHeader),
			{ timeout: '10 seconds' },
		).pipe(Effect.mapError(outboundCause))
		if (!stored || typeof stored !== 'string') return null

		{
			const outcome1 = yield* Effect.sync(() => {
				const parsed = JSON.parse(stored)
				if (isPendingTwoFactorSession(parsed)) {
					return [
						'return',
						{
							stableUserId: parsed.stableUserId,
							email: parsed.email,
							rememberMe: parsed.rememberMe,
						},
					] as const
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						return ['return', null] as const
					}),
				),
			)
			if (outcome1) return outcome1[1]
		}

		return null
	},
)
