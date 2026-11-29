import * as DateTime from 'effect/DateTime'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { createCookie } from 'remix/cookie'
import { isIssuedAtInvalidatedByPasswordChange } from '#worker/password-change-lockout.ts'
import { parsePersonId } from '@kody-internal/shared/owner-person-ids.ts'

const defaultSessionMaxAgeSeconds = 60 * 60 * 24 * 7
const rememberedSessionMaxAgeSeconds = 60 * 60 * 24 * 30
const rememberedSessionRenewAfterMs = 1000 * 60 * 60 * 24 * 14

export type AuthSession = {
	stableUserId: string
	email: string
	rememberMe: boolean
}

type StoredAuthSession = {
	v: 2
	stableUserId: string
	email: string
	rememberMe?: boolean
	issuedAt?: number
}

export type AuthSessionResult = {
	session: AuthSession | null
	setCookie: string | null
}

const session = isolateState(() => ({
	cookie: null as ReturnType<typeof createCookie> | null,
	secret: null as string | null,
}))

export function setAuthSessionSecret(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for session signing.')
	}

	if (session.current.cookie && session.current.secret === secret) {
		return
	}

	session.current.secret = secret
	session.current.cookie = createCookie('kody_session', {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: defaultSessionMaxAgeSeconds,
		secrets: [secret],
	})
}

function getSessionCookie() {
	if (!session.current.cookie) {
		throw new Error('Session cookie not configured. Call setAuthSessionSecret.')
	}

	return session.current.cookie
}

function isStoredAuthSession(value: unknown): value is StoredAuthSession {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 2 &&
		parsePersonId(record.stableUserId) !== null &&
		typeof record.email === 'string' &&
		record.email.length > 0 &&
		(record.rememberMe === undefined ||
			typeof record.rememberMe === 'boolean') &&
		(record.issuedAt === undefined ||
			(typeof record.issuedAt === 'number' &&
				Number.isFinite(record.issuedAt) &&
				record.issuedAt > 0))
	)
}

function getSessionMaxAgeSeconds(session: Pick<AuthSession, 'rememberMe'>) {
	return session.rememberMe
		? rememberedSessionMaxAgeSeconds
		: defaultSessionMaxAgeSeconds
}

/**
 * Absolute expiry of a `kody_session`. There is no schema-introduction
 * timestamp to grant a bounded grace window, so a missing `issuedAt`
 * (legacy v2 cookies from before the field was stamped on every write)
 * is treated as already expired.
 * Permanent: stored data or clients from before this change still exist.
 */
export function getAuthSessionExpiresAtMs(input: {
	rememberMe: boolean
	issuedAt: number | undefined
}) {
	if (typeof input.issuedAt !== 'number') {
		return 0
	}
	return (
		input.issuedAt +
		getSessionMaxAgeSeconds({ rememberMe: input.rememberMe }) * 1000
	)
}

/**
 * True when the cookie is past its absolute lifetime (7 days, or 30 with
 * remember-me). Missing `issuedAt` fails closed — same choice as
 * `getAuthSessionExpiresAtMs`.
 */
export function isAuthSessionExpired(input: {
	rememberMe: boolean
	issuedAt: number | undefined
	now?: number
}) {
	const now = input.now ?? DateTime.toEpochMillis(DateTime.nowUnsafe())
	return now > getAuthSessionExpiresAtMs(input)
}

function createStoredAuthSession(
	session: AuthSession,
	now: number,
): StoredAuthSession {
	// Always stamp issuedAt so password resets can invalidate every browser
	// session, not only remember-me cookies.
	return {
		v: 2,
		stableUserId: session.stableUserId,
		email: session.email,
		rememberMe: session.rememberMe ? true : undefined,
		issuedAt: now,
	}
}

/**
 * True when the signed cookie predates (or cannot prove it postdates) a
 * password change. Missing issuedAt fails closed once password_changed_at is
 * set, so legacy cookies cannot survive a reset.
 * Permanent: stored data or clients from before this change still exist.
 */
export function isAuthSessionInvalidatedByPasswordChange(input: {
	issuedAt: number | undefined
	passwordChangedAtMs: number | null
}): boolean {
	return isIssuedAtInvalidatedByPasswordChange({
		issuedAtMs: input.issuedAt,
		passwordChangedAtMs: input.passwordChangedAtMs,
	})
}

function normalizeAuthSession(session: StoredAuthSession): AuthSession {
	return {
		stableUserId: session.stableUserId,
		email: session.email,
		rememberMe: session.rememberMe === true,
	}
}

function shouldRenewRememberedSession(session: StoredAuthSession, now: number) {
	if (!session.rememberMe || typeof session.issuedAt !== 'number') {
		return false
	}

	return now - session.issuedAt >= rememberedSessionRenewAfterMs
}

function normalizeProto(value: string) {
	return value.trim().replace(/^"|"$/g, '').toLowerCase()
}

function getForwardedProto(request: Request) {
	const forwarded = request.headers.get('forwarded')
	if (forwarded) {
		for (const entry of forwarded.split(',')) {
			for (const pair of entry.split(';')) {
				const [key, rawValue] = pair.split('=')
				if (!key || !rawValue) continue
				if (key.trim().toLowerCase() === 'proto') {
					return normalizeProto(rawValue)
				}
			}
		}
	}

	const xForwardedProto = request.headers.get('x-forwarded-proto')
	if (xForwardedProto) {
		return normalizeProto(xForwardedProto.split(',')[0] ?? '')
	}

	return null
}

export function isSecureRequest(request: Request) {
	const forwardedProto = getForwardedProto(request)
	if (forwardedProto) {
		return forwardedProto === 'https'
	}

	return new URL(request.url).protocol === 'https:'
}

export const createAuthCookie = Effect.fn('auth-session.createAuthCookie')(
	function* (
		session: AuthSession,
		secure: boolean,
		now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
	) {
		return yield* outbound(
			'auth-session.serialize',
			() =>
				getSessionCookie().serialize(
					JSON.stringify(createStoredAuthSession(session, now)),
					{
						secure,
						maxAge: getSessionMaxAgeSeconds(session),
					},
				),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
	},
)

export const destroyAuthCookie = Effect.fn('auth-session.destroyAuthCookie')(
	function* (secure: boolean) {
		return yield* outbound(
			'auth-session.serialize',
			() =>
				getSessionCookie().serialize('', {
					secure,
					maxAge: 0,
					expires: new Date(0),
				}),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
	},
)

export type ParsedAuthSession = {
	session: AuthSession
	issuedAt: number | undefined
	setCookie: string | null
}

/**
 * Parse the signed session cookie and optionally renew a remember-me cookie.
 * Callers that need password-change invalidation should use `issuedAt`.
 */
export const readParsedAuthSession = Effect.fn(
	'auth-session.readParsedAuthSession',
)(function* (
	request: Request,
	now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): Effect.fn.Return<ParsedAuthSession | null, unknown> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null

	const stored = yield* outbound(
		'auth-session.parse',
		() => getSessionCookie().parse(cookieHeader),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
	if (!stored || typeof stored !== 'string') return null

	return yield* Effect.gen(function* () {
		const parsed = JSON.parse(stored)
		if (!isStoredAuthSession(parsed)) return null
		const session = normalizeAuthSession(parsed)
		const setCookie = shouldRenewRememberedSession(parsed, now)
			? yield* createAuthCookie(session, isSecureRequest(request), now)
			: null
		return {
			session,
			issuedAt: parsed.issuedAt,
			setCookie,
		}
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})

export const readAuthSessionResult = Effect.fn(
	'auth-session.readAuthSessionResult',
)(function* (
	request: Request,
	now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): Effect.fn.Return<AuthSessionResult, unknown> {
	const parsed = yield* readParsedAuthSession(request, now)
	if (!parsed) {
		return { session: null, setCookie: null }
	}
	return { session: parsed.session, setCookie: parsed.setCookie }
})
