import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { createCookie, type CookieOptions } from 'remix/cookie'
import { isIssuedAtInvalidatedByPasswordChange } from '#worker/password-change-lockout.ts'
import { parsePersonId } from '@kody-internal/shared/owner-person-ids.ts'

const defaultSessionMaxAgeSeconds = 60 * 60 * 24 * 7
const rememberedSessionMaxAgeSeconds = 60 * 60 * 24 * 30
export const rememberedSessionMaxAgeMs = rememberedSessionMaxAgeSeconds * 1000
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
	/** Random session family id; kept across remember-me renewal. */
	sid?: string
	/** A restored account starts a new active visit within the same family. */
	activationId?: string
	desktopPackageApp?: true
}

export type AuthSessionResult = {
	session: AuthSession | null
	setCookie: string | null
}

/**
 * On HTTPS the session cookie is `__Host-kody_session`: browsers only accept
 * that name host-only (Secure, `Path=/`, no `Domain`), so a sibling subdomain
 * cannot plant a `Domain=` session cookie that shadows the real one (session
 * fixation). Plain HTTP (local dev) cannot set `__Host-`, so it keeps the
 * unprefixed name. HTTPS reads never accept the unprefixed name.
 */
const secureAuthSessionCookieName = '__Host-kody_session'
const insecureAuthSessionCookieName = 'kody_session'

export function getAuthSessionCookieName(secure: boolean) {
	return secure ? secureAuthSessionCookieName : insecureAuthSessionCookieName
}

const session = isolateState(() => ({
	secureCookie: null as ReturnType<typeof createCookie> | null,
	insecureCookie: null as ReturnType<typeof createCookie> | null,
	secret: null as string | null,
}))

export function setAuthSessionSecret(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for session signing.')
	}

	if (session.current.secureCookie && session.current.secret === secret) {
		return
	}

	const options: CookieOptions = {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: defaultSessionMaxAgeSeconds,
		secrets: [secret],
	}
	session.current.secret = secret
	session.current.secureCookie = createCookie(secureAuthSessionCookieName, {
		...options,
		secure: true,
	})
	session.current.insecureCookie = createCookie(
		insecureAuthSessionCookieName,
		options,
	)
}

function getSessionCookie(secure: boolean) {
	const cookie = secure
		? session.current.secureCookie
		: session.current.insecureCookie
	if (!cookie) {
		throw new Error('Session cookie not configured. Call setAuthSessionSecret.')
	}

	return cookie
}

const sessionIdPattern = /^(?:[a-f0-9]{32}|legacy-[1-9][0-9]{0,15})$/

export function createAuthSessionId() {
	const bytes = crypto.getRandomValues(new Uint8Array(16))
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
		'',
	)
}

/**
 * Server-side revocation key. A cookie without `sid` uses its signed
 * `issuedAt` as the fallback key; renewal stores that key as `sid`.
 */
export function getAuthSessionId(issuedAt: number, sid?: string) {
	return sid ?? `legacy-${issuedAt}`
}

export function isStoredAuthSession(
	value: unknown,
): value is StoredAuthSession {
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
				record.issuedAt > 0)) &&
		(record.sid === undefined ||
			(typeof record.sid === 'string' && sessionIdPattern.test(record.sid))) &&
		(record.activationId === undefined ||
			(typeof record.activationId === 'string' &&
				sessionIdPattern.test(record.activationId))) &&
		(record.desktopPackageApp === undefined ||
			record.desktopPackageApp === true)
	)
}

function getSessionMaxAgeSeconds(session: Pick<AuthSession, 'rememberMe'>) {
	return session.rememberMe
		? rememberedSessionMaxAgeSeconds
		: defaultSessionMaxAgeSeconds
}

/**
 * Absolute expiry of a session cookie. There is no schema-introduction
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
	const now = input.now ?? Date.now()
	return now > getAuthSessionExpiresAtMs(input)
}

function createStoredAuthSession(
	session: AuthSession,
	now: number,
	sessionId: string,
	activationId?: string,
): StoredAuthSession {
	// Always stamp issuedAt so password resets can invalidate every browser
	// session, not only remember-me cookies.
	return {
		v: 2,
		stableUserId: session.stableUserId,
		email: session.email,
		rememberMe: session.rememberMe ? true : undefined,
		issuedAt: now,
		sid: sessionId,
		activationId,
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

/**
 * Cookie `Secure` follows the request URL, never client-supplied `Forwarded` /
 * `X-Forwarded-Proto` (Workers and the `kody dev` proxy set the real scheme).
 */
export function isSecureRequest(request: Request) {
	return new URL(request.url).protocol === 'https:'
}

/**
 * Which of a `__Host-` cookie and its plain local-dev fallback to read. Signed
 * values do not bind their cookie name, so on HTTPS only the `__Host-` cookie
 * counts: a plain-name cookie can be planted over plaintext HTTP or from a
 * sibling host.
 */
export function hostCookiesToRead<T>(
	request: Request,
	cookies: { secure: T; insecure: T },
): Array<T> {
	return isSecureRequest(request)
		? [cookies.secure]
		: [cookies.secure, cookies.insecure]
}

/**
 * Reuse `sessionId` when re-minting a session in the same revocation family
 * (for example, remember-me renewal). Fresh sessions get a random id.
 */
export async function createAuthCookie(
	session: AuthSession,
	secure: boolean,
	now = Date.now(),
	sessionId: string = createAuthSessionId(),
	activationId?: string,
) {
	return getSessionCookie(secure).serialize(
		JSON.stringify(
			createStoredAuthSession(session, now, sessionId, activationId),
		),
		{
			secure,
			maxAge: getSessionMaxAgeSeconds(session),
		},
	)
}

export async function destroyAuthCookie(secure: boolean) {
	return getSessionCookie(secure).serialize('', {
		secure,
		maxAge: 0,
		expires: new Date(0),
	})
}

export async function restoreAuthCookie(
	session: AuthSession & {
		issuedAt: number
		sid?: string
		desktopPackageApp?: true
	},
	secure: boolean,
	now = Date.now(),
) {
	const maxAge = Math.floor((getAuthSessionExpiresAtMs(session) - now) / 1000)
	if (maxAge <= 0) return destroyAuthCookie(secure)
	return getSessionCookie(secure).serialize(
		JSON.stringify({
			...createStoredAuthSession(
				session,
				session.issuedAt,
				getAuthSessionId(session.issuedAt, session.sid),
				createAuthSessionId(),
			),
			desktopPackageApp: session.desktopPackageApp,
		}),
		{ secure, maxAge },
	)
}

export type ParsedAuthSession = {
	session: AuthSession
	issuedAt: number | undefined
	/** Revocation key checked by `resolveRequestAuth`; null only without `issuedAt`. */
	sessionId: string | null
	/** The first activation uses the session id. Only a switch changes it. */
	activationId?: string
	setCookie: string | null
	desktopPackageApp?: true
}

/**
 * Parse the signed session cookie and optionally renew a remember-me cookie.
 * Parsing is not authentication: `resolveRequestAuth` checks expiry,
 * password-change invalidation and sign-out revocation.
 */
export async function readParsedAuthSession(
	request: Request,
	now = Date.now(),
): Promise<ParsedAuthSession | null> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null

	const stored = await getSessionCookie(isSecureRequest(request)).parse(
		cookieHeader,
	)
	if (!stored || typeof stored !== 'string') return null

	try {
		const parsed = JSON.parse(stored)
		if (!isStoredAuthSession(parsed)) return null
		const session = normalizeAuthSession(parsed)
		const sessionId =
			typeof parsed.issuedAt === 'number'
				? getAuthSessionId(parsed.issuedAt, parsed.sid)
				: (parsed.sid ?? null)
		const setCookie =
			sessionId &&
			!parsed.desktopPackageApp &&
			!/(?:^|;\s*)(?:__Host-)?kody_add_account=/.test(cookieHeader) &&
			shouldRenewRememberedSession(parsed, now)
				? await createAuthCookie(
						session,
						isSecureRequest(request),
						now,
						sessionId,
						parsed.activationId,
					)
				: null
		return {
			session,
			issuedAt: parsed.issuedAt,
			sessionId,
			...(parsed.activationId && { activationId: parsed.activationId }),
			setCookie,
			...(parsed.desktopPackageApp ? { desktopPackageApp: true } : {}),
		}
	} catch (error) {
		// Hot path: one log per failed parse, then the request is signed out.
		reportHandledError('read-parsed-auth-session-parse', error)
		return null
	}
}

export async function readAuthSessionResult(
	request: Request,
	now = Date.now(),
): Promise<AuthSessionResult> {
	const parsed = await readParsedAuthSession(request, now)
	if (!parsed) {
		return { session: null, setCookie: null }
	}
	return { session: parsed.session, setCookie: parsed.setCookie }
}
