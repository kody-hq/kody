import { createCookie } from 'remix/cookie'
import {
	consumeAuthCeremonyNonce,
	isAuthCeremonyIssuedAtFresh,
	issueAuthCeremonyNonce,
} from '#app/auth-ceremony-nonces.ts'
import {
	isOauthProviderId,
	type OauthProviderId,
} from '#app/oauth-providers.ts'

/**
 * Short-lived signed cookie that carries the social-login round-trip state:
 * the CSRF `state` value, the PKCE code verifier, the post-login redirect
 * target, and an optional guest claim.
 * Written when the flow starts and cleared by the callback. The signed value
 * also carries `issuedAt` and a single-use D1 nonce the callback consumes, so
 * expired, replayed or already-cleared state fails server-side.
 */
const oauthLoginStateMaxAgeSeconds = 60 * 10
const oauthLoginStateMaxAgeMs = oauthLoginStateMaxAgeSeconds * 1000

export type OauthLoginState = {
	provider: OauthProviderId
	state: string
	codeVerifier: string
	redirectTo: string | null
	addAccount?: true
	reauthIndex?: number
	linkPersonId?: string | null
	/** Set when the round trip claims a guest account from `/claim/<code>`. */
	guestClaim?: { code: string; username: string | null } | null
}

type StoredOauthLoginState = OauthLoginState & {
	v: 2
	issuedAt: number
	nonce: string
}

let stateCookie: ReturnType<typeof createCookie> | null = null
let stateSecret: string | null = null

export function setOauthLoginStateSecret(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for OAuth login state signing.')
	}

	if (stateCookie && stateSecret === secret) {
		return
	}

	stateSecret = secret
	stateCookie = createCookie('kody_oauth_login', {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: oauthLoginStateMaxAgeSeconds,
		secrets: [secret],
	})
}

function getStateCookie() {
	if (!stateCookie) {
		throw new Error(
			'OAuth login state cookie not configured. Call setOauthLoginStateSecret.',
		)
	}

	return stateCookie
}

function isStoredOauthLoginState(
	value: unknown,
): value is StoredOauthLoginState {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 2 &&
		typeof record.issuedAt === 'number' &&
		typeof record.nonce === 'string' &&
		record.nonce.length > 0 &&
		typeof record.provider === 'string' &&
		isOauthProviderId(record.provider) &&
		typeof record.state === 'string' &&
		record.state.length > 0 &&
		typeof record.codeVerifier === 'string' &&
		record.codeVerifier.length > 0 &&
		(record.redirectTo === null || typeof record.redirectTo === 'string') &&
		(record.addAccount === undefined || record.addAccount === true) &&
		(record.reauthIndex === undefined ||
			(record.addAccount === true &&
				typeof record.reauthIndex === 'number' &&
				Number.isSafeInteger(record.reauthIndex) &&
				record.reauthIndex >= 0)) &&
		(record.linkPersonId == null || typeof record.linkPersonId === 'string') &&
		isGuestClaimField(record.guestClaim)
	)
}

function isGuestClaimField(value: unknown) {
	if (value === undefined || value === null) return true
	if (typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		typeof record.code === 'string' &&
		record.code.length > 0 &&
		(record.username === null || typeof record.username === 'string')
	)
}

export async function createOauthLoginStateCookie(
	state: OauthLoginState,
	secure: boolean,
	db: D1Database,
) {
	const issuedAt = Date.now()
	const nonce = await issueAuthCeremonyNonce({
		db,
		purpose: 'oauth_login',
		ttlMs: oauthLoginStateMaxAgeMs,
		now: issuedAt,
	})
	return getStateCookie().serialize(
		JSON.stringify({
			...state,
			v: 2,
			issuedAt,
			nonce,
		} satisfies StoredOauthLoginState),
		{ secure },
	)
}

export async function destroyOauthLoginStateCookie(secure: boolean) {
	return getStateCookie().serialize('', {
		secure,
		maxAge: 0,
		expires: new Date(0),
	})
}

/**
 * Reads the signed state and consumes its nonce, so each login round trip
 * completes at most once and only within the ten-minute window.
 */
export async function consumeOauthLoginState(
	request: Request,
	db: D1Database,
): Promise<OauthLoginState | null> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null

	const stored = await getStateCookie().parse(cookieHeader)
	if (!stored || typeof stored !== 'string') return null

	let parsed: unknown
	try {
		parsed = JSON.parse(stored)
	} catch {
		return null
	}
	if (!isStoredOauthLoginState(parsed)) return null
	const now = Date.now()
	if (
		!isAuthCeremonyIssuedAtFresh(parsed.issuedAt, oauthLoginStateMaxAgeMs, now)
	) {
		return null
	}
	const consumed = await consumeAuthCeremonyNonce({
		db,
		purpose: 'oauth_login',
		nonce: parsed.nonce,
		now,
	})
	if (!consumed) return null
	const { v: _v, issuedAt: _issuedAt, nonce: _nonce, ...state } = parsed
	return state
}
