import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { createCookie } from 'remix/cookie'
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

type VisitOrder = {
	/** The visit's start stays fixed across renewals and email updates. */
	activatedAt?: number
	/** Only a retry of a lost response starts a new cookie generation. */
	generation?: number
	/** Later sign-ins can reuse a retry's cookie name without being retries. */
	isRetry?: boolean
	/** The original visit or saved account list shared by replacement attempts. */
	retryRoot?: string
}

type StoredAuthSession = VisitOrder & {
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

export function getAuthSessionCookieName(secure: boolean, generation = 0) {
	const name = secure
		? secureAuthSessionCookieName
		: insecureAuthSessionCookieName
	return generation ? name + '_retry_' + generation : name
}

// A response that was missing during recovery can still arrive later. Only
// recovery advances the name, so the late write cannot replace its cookie.
// The signed value must carry the same generation as the cookie name.
function authCookieGenerations(header: string, secure: boolean) {
	const prefix = getAuthSessionCookieName(secure) + '_retry_'
	const generations = new Set([0])
	if (!header.includes(prefix)) return generations
	for (const pair of header.split(';')) {
		const name = pair.trimStart().split('=', 1)[0]!
		if (!name.startsWith(prefix)) continue
		const slot = name.replace(/_renewal$/, '')
		const value = Number(slot.slice(prefix.length))
		if (Number.isSafeInteger(value) && value > 0 && slot === prefix + value)
			generations.add(value)
	}
	return generations
}

function createSessionCookie(
	secret: string,
	secure: boolean,
	generation = 0,
	renewal = false,
) {
	const name = getAuthSessionCookieName(secure, generation)
	return createCookie(renewal ? name + '_renewal' : name, {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		secure,
		maxAge: defaultSessionMaxAgeSeconds,
		secrets: [secret],
	})
}

const session = isolateState(() => ({
	secureCookie: null as ReturnType<typeof createCookie> | null,
	insecureCookie: null as ReturnType<typeof createCookie> | null,
	secret: null as string | null,
}))

export function setAuthSessionSecret(secret: string) {
	if (!secret) throw new Error('Missing COOKIE_SECRET for session signing.')
	if (session.current.secret === secret) return
	session.current.secret = secret
	session.current.secureCookie = createSessionCookie(secret, true)
	session.current.insecureCookie = createSessionCookie(secret, false)
}

function getSessionCookie(secure: boolean, generation = 0, renewal = false) {
	const { secret, secureCookie, insecureCookie } = session.current
	const cookie = secure ? secureCookie : insecureCookie
	if (!cookie || !secret) {
		throw new Error('Session cookie not configured. Call setAuthSessionSecret.')
	}
	return generation || renewal
		? createSessionCookie(secret, secure, generation, renewal)
		: cookie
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
		(record.activatedAt === undefined ||
			(typeof record.activatedAt === 'number' &&
				Number.isFinite(record.activatedAt) &&
				record.activatedAt > 0)) &&
		(record.generation === undefined ||
			(typeof record.generation === 'number' &&
				Number.isSafeInteger(record.generation) &&
				record.generation > 0)) &&
		(record.isRetry === undefined || record.isRetry === true) &&
		(record.retryRoot === undefined ||
			(typeof record.retryRoot === 'string' && record.retryRoot.length > 0)) &&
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

/** A restored cookie needs a whole second of its original lifetime. */
export function remainingAuthCookieSeconds(
	session: Pick<AuthSession, 'rememberMe'> & { issuedAt: number },
	now = Date.now(),
) {
	return Math.floor((getAuthSessionExpiresAtMs(session) - now) / 1000)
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
	{
		generation = 0,
		activatedAt,
		retryRoot,
		isRetry,
		maxAge,
	}: VisitOrder & {
		maxAge?: number
	} = {},
) {
	return getSessionCookie(secure, generation).serialize(
		JSON.stringify({
			...createStoredAuthSession(session, now, sessionId, activationId),
			activatedAt,
			retryRoot,
			isRetry: isRetry || undefined,
			generation: generation || undefined,
		}),
		{
			secure,
			maxAge: maxAge ?? getSessionMaxAgeSeconds(session),
		},
	)
}

function expireAuthCookie(
	secure: boolean,
	generation: number,
	renewal = false,
) {
	return getSessionCookie(secure, generation, renewal).serialize('', {
		secure,
		maxAge: 0,
		expires: new Date(0),
	})
}

export type SessionCookieHeader = string | Array<string>

export function appendSessionCookies(
	headers: Headers,
	value?: SessionCookieHeader | null,
) {
	if (value) {
		for (const cookie of Array.isArray(value) ? value : [value])
			headers.append('Set-Cookie', cookie)
	}
	return headers
}

/** A renewal can outlive the primary cookie, so invalidate both together. */
export async function destroyAuthCookie(
	request: Request,
): Promise<SessionCookieHeader> {
	const cookies = await clearPreviousAuthCookies(request)
	return cookies.length === 1 ? cookies[0]! : cookies
}

/** Clear only the slots this browser actually sent, never a future retry. */
export async function clearPreviousAuthCookies(
	request: Request,
	keepGeneration?: number,
) {
	const secure = isSecureRequest(request)
	const header = request.headers.get('Cookie') ?? ''
	const cookies: Array<string> = []
	const generations = authCookieGenerations(header, secure)
	// A recovery writes a new slot. Its response may arrive after an expired
	// cookie was replaced with a new sign-in under the original name.
	if (keepGeneration !== undefined && !generations.has(keepGeneration))
		return cookies
	for (const generation of generations) {
		const name = getAuthSessionCookieName(secure, generation)
		if (generation !== keepGeneration && header.includes(name + '='))
			cookies.push(await expireAuthCookie(secure, generation))
		if (header.includes(name + '_renewal='))
			cookies.push(await expireAuthCookie(secure, generation, true))
	}
	if (keepGeneration === undefined && !cookies.length)
		cookies.push(await expireAuthCookie(secure, 0))
	return cookies
}

export async function restoreAuthCookie(
	session: AuthSession & {
		issuedAt: number
		sid?: string
		desktopPackageApp?: true
	},
	secure: boolean,
	now = Date.now(),
	activationId = createAuthSessionId(),
	{ generation = 0, activatedAt = now, retryRoot, isRetry }: VisitOrder = {},
) {
	// Restoring a saved account starts a visit but keeps its original expiry.
	const maxAge = remainingAuthCookieSeconds(session, now)
	if (maxAge <= 0) return expireAuthCookie(secure, generation)
	return getSessionCookie(secure, generation).serialize(
		JSON.stringify({
			...createStoredAuthSession(
				session,
				session.issuedAt,
				getAuthSessionId(session.issuedAt, session.sid),
				activationId,
			),
			activatedAt,
			retryRoot,
			isRetry: isRetry || undefined,
			generation: generation || undefined,
			desktopPackageApp: session.desktopPackageApp,
		}),
		{ secure, maxAge },
	)
}

export type ParsedAuthSession = VisitOrder & {
	session: AuthSession
	issuedAt: number | undefined
	/** Revocation key checked by `resolveRequestAuth`; null only without `issuedAt`. */
	sessionId: string | null
	/** The first activation uses the session id. Only a switch changes it. */
	activationId?: string
	setCookie: string | null
	desktopPackageApp?: true
}

/** An email correction keeps the visit and its expiry. Only a renewal
 * can extend the lifetime of a device sign-in and its sign-out link. */
export function updateAuthCookieEmail(
	request: Request,
	parsed: ParsedAuthSession,
	email: string,
) {
	if (!parsed.sessionId || !parsed.issuedAt) return null
	const maxAge = remainingAuthCookieSeconds({
		rememberMe: parsed.session.rememberMe,
		issuedAt: parsed.issuedAt,
	})
	if (maxAge < 1) return null
	return createAuthCookie(
		{ ...parsed.session, email },
		isSecureRequest(request),
		parsed.issuedAt,
		parsed.sessionId,
		parsed.activationId,
		{
			maxAge,
			generation: parsed.generation,
			isRetry: parsed.isRetry,
			activatedAt: parsed.activatedAt ?? parsed.issuedAt,
			retryRoot: parsed.retryRoot,
		},
	)
}

async function readStoredAuthSession(
	header: string,
	secure: boolean,
	generation: number,
	renewal = false,
) {
	const stored = await getSessionCookie(secure, generation, renewal).parse(
		header,
	)
	if (!stored || typeof stored !== 'string') return null
	const value: unknown = JSON.parse(stored)
	return isStoredAuthSession(value) && (value.generation ?? 0) === generation
		? value
		: null
}

// A browser can still carry a recovery visit that lost to a newer sign-in.
// Signing out of all accounts revokes every signed family in this browser,
// including a renewal whose primary cookie has already expired.
export async function readBrowserSignOutKeys(request: Request) {
	const header = request.headers.get('Cookie') ?? ''
	const secure = isSecureRequest(request)
	const visits = []
	for (const generation of authCookieGenerations(header, secure)) {
		const name = getAuthSessionCookieName(secure, generation)
		for (const renewal of [false, true]) {
			if (!header.includes(name + (renewal ? '_renewal=' : '='))) continue
			const value = await readStoredAuthSession(
				header,
				secure,
				generation,
				renewal,
			)
			if (!value?.issuedAt) continue
			// A restored visit and a delayed renewal can share a family
			// while naming different account changes.
			visits.push({
				personId: value.stableUserId,
				sessionId: getAuthSessionId(value.issuedAt, value.sid),
				activationId: value.activationId,
			})
		}
	}
	return visits
}

// The original cookie can expire before its rolling renewal. While both
// are present, the renewal may only extend that exact visit.
function matchesRenewal(
	original: StoredAuthSession | null,
	renewed: StoredAuthSession,
) {
	if (
		!renewed.rememberMe ||
		!renewed.issuedAt ||
		!renewed.sid ||
		renewed.desktopPackageApp
	)
		return false
	if (!original) return true
	return (
		original.rememberMe &&
		!original.desktopPackageApp &&
		original.stableUserId === renewed.stableUserId &&
		original.issuedAt &&
		original.issuedAt < renewed.issuedAt &&
		getAuthSessionId(original.issuedAt, original.sid) === renewed.sid &&
		original.activationId === renewed.activationId
	)
}

// A fresh sign-in starts its own series of attempts. Older cookies and the
// first visit in a series already have a unique activation or session ID.
function visitRoot(visit: StoredAuthSession) {
	return (
		visit.retryRoot ??
		visit.activationId ??
		visit.sid ??
		(visit.issuedAt ? getAuthSessionId(visit.issuedAt) : undefined)
	)
}

// At the same signed time, take the last attempt for each visit or picker
// before preferring a fresh sign-in over a retry from another visit.
async function readLatestVisit(header: string, secure: boolean) {
	let latestStart = 0
	const latest = new Map<string | undefined, StoredAuthSession>()
	const generations = [...authCookieGenerations(header, secure)].sort(
		(a, b) => a - b,
	)
	for (const generation of generations) {
		let candidate = await readStoredAuthSession(header, secure, generation)
		const name = getAuthSessionCookieName(secure, generation)
		if (header.includes(name + '_renewal=')) {
			const renewed = await readStoredAuthSession(
				header,
				secure,
				generation,
				true,
			)
			if (renewed && matchesRenewal(candidate, renewed)) candidate = renewed
		}
		if (generations.length === 1) return candidate
		if (!candidate) continue
		const start = candidate.activatedAt ?? candidate.issuedAt ?? 0
		if (start < latestStart) continue
		if (start > latestStart) {
			latestStart = start
			latest.clear()
		}
		// Generations are read in ascending order.
		latest.set(visitRoot(candidate), candidate)
	}
	let retry: StoredAuthSession | null = null
	for (const visit of latest.values()) {
		if (!visit.isRetry) return visit
		retry ??= visit
	}
	return retry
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

	const secure = isSecureRequest(request)
	try {
		const parsed = await readLatestVisit(cookieHeader, secure)
		if (!parsed) return null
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
				? await getSessionCookie(secure, parsed.generation, true).serialize(
						JSON.stringify({
							...parsed,
							activatedAt: parsed.activatedAt ?? parsed.issuedAt,
							issuedAt: now,
							sid: sessionId,
						}),
						{ maxAge: rememberedSessionMaxAgeSeconds },
					)
				: null
		return {
			session,
			issuedAt: parsed.issuedAt,
			sessionId,
			...(parsed.activationId && { activationId: parsed.activationId }),
			...(parsed.activatedAt && { activatedAt: parsed.activatedAt }),
			...(parsed.generation && { generation: parsed.generation }),
			...(parsed.isRetry && { isRetry: true }),
			retryRoot: visitRoot(parsed),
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
