import { createCookie } from 'remix/cookie'
import { isSecureRequest } from '#app/auth-session.ts'
import {
	consumeAuthCeremonyNonce,
	isAuthCeremonyIssuedAtFresh,
	issueAuthCeremonyNonce,
} from '#app/auth-ceremony-nonces.ts'
import { parsePersonId } from '@kody-internal/shared/owner-person-ids.ts'

/**
 * WebAuthn ceremony state. The challenge lives in a short-lived signed
 * cookie (Epic Stack pattern) that also carries a signed `issuedAt` and a
 * single-use nonce stored in D1, so verify rejects expired, replayed or
 * already-cleared challenges server-side.
 */
const challengeMaxAgeSeconds = 60 * 10
const challengeMaxAgeMs = challengeMaxAgeSeconds * 1000

export type WebAuthnChallenge = {
	challenge: string
	webauthnUserId?: string
	/** Registration only: the app user the ceremony was started for. */
	stableUserId?: string
}

type StoredWebAuthnChallenge = WebAuthnChallenge & {
	v: 3
	issuedAt: number
	nonce: string
}

let challengeCookie: ReturnType<typeof createCookie> | null = null
let challengeSecret: string | null = null

export function setWebAuthnChallengeSecret(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for WebAuthn challenge signing.')
	}

	if (challengeCookie && challengeSecret === secret) {
		return
	}

	challengeSecret = secret
	challengeCookie = createCookie('kody_webauthn_challenge', {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: challengeMaxAgeSeconds,
		secrets: [secret],
	})
}

function getChallengeCookie() {
	if (!challengeCookie) {
		throw new Error(
			'WebAuthn challenge cookie not configured. Call setWebAuthnChallengeSecret.',
		)
	}

	return challengeCookie
}

function isWebAuthnChallenge(value: unknown): value is StoredWebAuthnChallenge {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 3 &&
		typeof record.issuedAt === 'number' &&
		typeof record.nonce === 'string' &&
		record.nonce.length > 0 &&
		typeof record.challenge === 'string' &&
		record.challenge.length > 0 &&
		(record.webauthnUserId === undefined ||
			typeof record.webauthnUserId === 'string') &&
		(record.stableUserId === undefined ||
			parsePersonId(record.stableUserId) !== null)
	)
}

export async function createWebAuthnChallengeCookie(
	data: WebAuthnChallenge,
	secure: boolean,
	db: D1Database,
) {
	const issuedAt = Date.now()
	const nonce = await issueAuthCeremonyNonce({
		db,
		purpose: 'webauthn',
		ttlMs: challengeMaxAgeMs,
		now: issuedAt,
	})
	return getChallengeCookie().serialize(
		JSON.stringify({
			...data,
			v: 3,
			issuedAt,
			nonce,
		} satisfies StoredWebAuthnChallenge),
		{ secure },
	)
}

export async function destroyWebAuthnChallengeCookie(secure: boolean) {
	return getChallengeCookie().serialize('', {
		secure,
		maxAge: 0,
		expires: new Date(0),
	})
}

/**
 * Reads the signed challenge and consumes its nonce, so each challenge
 * verifies at most once and only within the ceremony window.
 */
export async function consumeWebAuthnChallenge(
	request: Request,
	db: D1Database,
): Promise<WebAuthnChallenge | null> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null

	const stored = await getChallengeCookie().parse(cookieHeader)
	if (!stored || typeof stored !== 'string') return null

	let parsed: unknown
	try {
		parsed = JSON.parse(stored)
	} catch {
		return null
	}
	if (!isWebAuthnChallenge(parsed)) return null
	const now = Date.now()
	if (!isAuthCeremonyIssuedAtFresh(parsed.issuedAt, challengeMaxAgeMs, now)) {
		return null
	}
	const consumed = await consumeAuthCeremonyNonce({
		db,
		purpose: 'webauthn',
		nonce: parsed.nonce,
		now,
	})
	if (!consumed) return null
	return {
		challenge: parsed.challenge,
		webauthnUserId: parsed.webauthnUserId,
		stableUserId: parsed.stableUserId,
	}
}

/**
 * The relying party is derived from the request host so local dev,
 * preview, and production all work without extra configuration.
 */
export function getWebAuthnConfig(request: Request) {
	const url = new URL(request.url)
	const protocol = isSecureRequest(request) ? 'https' : 'http'
	return {
		rpName: 'kody',
		rpID: url.hostname,
		origin: `${protocol}://${url.host}`,
	}
}
