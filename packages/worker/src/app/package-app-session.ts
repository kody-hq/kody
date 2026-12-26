import {
	isolateCollection,
	isolateState,
} from '@kody-internal/shared/isolate-state.ts'
import { createCookie } from 'remix/cookie'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { isSecureRequest } from '#app/auth-session.ts'
import { isAuthSessionRevoked } from '#app/auth-session-revocation.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { parsePersonId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppVisitSession } from '@kody-internal/shared/runtime-worker.ts'
import {
	isAppVisitSessionCredential,
	type AppVisitSessionCredential,
} from '#worker/app-visit/session-credential.ts'

/**
 * Host-only session for one package app on a package-app origin.
 *
 * Shared hosts (`{username}.kody.run`) serve many apps under
 * `/packages/{leaf}`. `__Host-` cookies must use `Path=/` and cannot set
 * `Domain`, so path scoping is unavailable. Sessions are therefore scoped by
 * cookie *name*: `__Host-kody_pkg_session_<sha256(leaf)[0:12]>` (same pattern
 * as package-app access tickets). Logout clears only that app's cookie.
 *
 * Embedded visits add a hash of the app and active visit to the name so a
 * delayed response cannot replace another account's frame cookie.
 *
 * This cookie is deliberately *not* `kody_session`:
 *
 * - a different name family, so the app origin's session parser never sees it;
 * - a different signing secret (derived from `COOKIE_SECRET` with a purpose
 *   label), so a value signed for this cookie can never verify as an app
 *   session even if it were replayed under the other name;
 * - a different payload shape, so it cannot satisfy the app session schema.
 *
 * On secure requests the cookie is named with the `__Host-` prefix, which
 * browsers only accept when it is `Secure`, has no `Domain` attribute, and
 * has `Path=/`. Plain-HTTP local development falls back to an unprefixed name
 * because browsers refuse `__Host-` cookies on insecure origins.
 *
 * The handoff or OAuth exchange supplies the expiration. This module requires
 * it when issuing a cookie and checks it when reading one.
 *
 * Reads require a per-app cookie name and a `v: 3` payload for the same leaf.
 *
 * A session an agent opened with an `appOpenLink` URL also carries the
 * credential that minted the link (`credential`): its token scopes and
 * profile chain. Every request under that cookie is authorized as that
 * credential, the way `appFetch` authorizes the same token, and never as
 * the person's whole account.
 */

const securePackageAppSessionCookiePrefix = '__Host-kody_pkg_session_'
const insecurePackageAppSessionCookiePrefix = 'kody_pkg_session_'
/** Default Max-Age when serialize omits an explicit remaining lifetime. */
const packageAppSessionDefaultMaxAgeSeconds = 60 * 60 * 12
const packageAppSessionSecretPurpose = 'kody-package-app-session:v2'

/** A frame belongs to the exact app origin and Kody sign-in that opened it. */
export type PackageAppFrameBinding = {
	origin: string
	sessionId: string
	activationId: string
}

// A visitor can sign out while a launch is in flight or while a tab sleeps.
// Check both before issuing a frame cookie and before using one, even on a ticket hit.
export async function isPackageAppFrameRevoked(
	env: Env,
	visit: Pick<RuntimePackageAppVisitSession, 'stableUserId' | 'frame'>,
) {
	if (!visit.frame) return false
	return isAuthSessionRevoked(env.APP_DB, {
		personId: visit.stableUserId,
		sessionId: visit.frame.sessionId,
		activationId: visit.frame.activationId,
	})
}

export function isPackageAppFrameBinding(
	value: unknown,
): value is PackageAppFrameBinding {
	return (
		!!value &&
		typeof value === 'object' &&
		'origin' in value &&
		typeof value.origin === 'string' &&
		value.origin.length > 0 &&
		'sessionId' in value &&
		typeof value.sessionId === 'string' &&
		value.sessionId.length > 0 &&
		'activationId' in value &&
		typeof value.activationId === 'string' &&
		value.activationId.length > 0
	)
}

export type PackageAppSession = {
	stableUserId: string
	username: string
	frame?: PackageAppFrameBinding
	/** Set for an agent's visit; absent for a person's own browser session. */
	credential?: AppVisitSessionCredential
	/**
	 * Host the agent's visit was opened on. Required with `credential`: an
	 * agent's session is good for one app on one host, never a same-named
	 * app on another host.
	 */
	host?: string
}

type StoredPackageAppSession = {
	v: 3
	frame?: PackageAppFrameBinding
	stableUserId: string
	pkgUsername: string
	/** Lowercased package leaf this cookie authorizes. */
	app: string
	issuedAt: number
	expiresAt: number
	credential?: AppVisitSessionCredential
	/** Lowercased host an agent's session is bound to. */
	host?: string
}

export type ParsedPackageAppSession = {
	session: PackageAppSession
	issuedAt: number
	expiresAt: number
}

export function remainingCookieMaxAgeSeconds(
	expiresAt: number,
	now = Date.now(),
) {
	const remaining = Math.floor((expiresAt - now) / 1000)
	return remaining > 0 ? remaining : null
}

const cachedSecret = isolateState(
	(): { sourceSecret: string; derivedSecret: string } | null => null,
)

const cookieCache = isolateCollection(
	new Map<string, ReturnType<typeof createCookie>>(),
)

async function getDerivedSecret(env: Env) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for package app session signing.')
	}
	if (cachedSecret.current?.sourceSecret === secret)
		return cachedSecret.current.derivedSecret
	const derivedSecret = await sha256Base64Url(
		`${packageAppSessionSecretPurpose}:${secret}`,
	)
	cachedSecret.current = { sourceSecret: secret, derivedSecret }
	cookieCache.clear()
	return derivedSecret
}

async function packageAppSessionCookieName(slug: string, secure: boolean) {
	const appTag = (await sha256Base64Url(slug.trim().toLowerCase())).slice(0, 12)
	return `${secure ? securePackageAppSessionCookiePrefix : insecurePackageAppSessionCookiePrefix}${appTag}`
}

async function getNamedPackageAppSessionCookie(
	env: Env,
	name: string,
	secure: boolean,
) {
	const derivedSecret = await getDerivedSecret(env)
	const cacheKey = `${secure ? 's' : 'i'}:${name}:${derivedSecret}`
	const cached = cookieCache.get(cacheKey)
	if (cached) return cached
	const cookie = createCookie(name, {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: packageAppSessionDefaultMaxAgeSeconds,
		secrets: [derivedSecret],
		...(secure ? { secure: true } : {}),
	})
	// Frame names vary by activation. Do not retain a cache entry per visit.
	if (!name.endsWith('_frame')) cookieCache.set(cacheKey, cookie)
	return cookie
}

// A response already on its way from a retired visit must not replace the
// next account's cookie. Keep the activation id inside the signed payload.
async function frameCookieName(appName: string, frame: PackageAppFrameBinding) {
	const tag = (await sha256Base64Url(appName + ':' + frame.activationId)).slice(
		0,
		12,
	)
	return `${appName}_${tag}_frame`
}

function frameCookieNames(cookieHeader: string, appName: string) {
	const names = new Set<string>()
	for (const pair of cookieHeader.split(';')) {
		const name = pair.split('=', 1)[0]!.trim()
		if (
			name.startsWith(appName) &&
			/^_[\w-]{12}_frame$/.test(name.slice(appName.length))
		) {
			names.add(name)
		}
	}
	return [...names]
}

function isStoredPackageAppSession(
	value: unknown,
): value is StoredPackageAppSession {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 3 &&
		(record.frame === undefined ||
			(isPackageAppFrameBinding(record.frame) && !record.credential)) &&
		parsePersonId(record.stableUserId) !== null &&
		typeof record.pkgUsername === 'string' &&
		record.pkgUsername.length > 0 &&
		typeof record.app === 'string' &&
		record.app.length > 0 &&
		typeof record.issuedAt === 'number' &&
		Number.isFinite(record.issuedAt) &&
		record.issuedAt > 0 &&
		typeof record.expiresAt === 'number' &&
		Number.isFinite(record.expiresAt) &&
		record.expiresAt > 0 &&
		(record.credential === undefined ||
			(isAppVisitSessionCredential(record.credential) &&
				typeof record.host === 'string' &&
				record.host.length > 0))
	)
}

/** Keep the ordinary Lax visit independent even if a browser ignores Partitioned. */
function visitCookieOptions(secure: boolean, embedded: boolean) {
	return embedded
		? { secure: true, sameSite: 'None' as const, partitioned: true }
		: { secure }
}

function expireCookieHeader(
	cookie: ReturnType<typeof createCookie>,
	options: ReturnType<typeof visitCookieOptions>,
) {
	return cookie.serialize('', {
		...options,
		maxAge: 0,
		expires: new Date(0),
	})
}

export async function createPackageAppSessionCookie(input: {
	env: Env
	session: PackageAppSession
	/** Frame exchanges can remove earlier visits present in this request. */
	request?: Request
	/** Package leaf this session authorizes on this host. */
	slug: string
	secure: boolean
	expiresAt: number
	now?: number
}): Promise<Array<string>> {
	const now = input.now ?? Date.now()
	const maxAge = remainingCookieMaxAgeSeconds(input.expiresAt, now)
	if (maxAge == null) {
		throw new Error('Package app session expiresAt is not in the future.')
	}
	const slug = input.slug.trim().toLowerCase()
	const { credential } = input.session
	const host = input.session.host?.trim().toLowerCase()
	if (credential && !host) {
		throw new Error('An agent package app session needs the host it is for.')
	}
	const frame = input.session.frame
	const appName = await packageAppSessionCookieName(slug, input.secure)
	const name = frame ? await frameCookieName(appName, frame) : appName
	const cookie = await getNamedPackageAppSessionCookie(
		input.env,
		name,
		input.secure,
	)
	const setCookie = await cookie.serialize(
		JSON.stringify({
			v: 3,
			stableUserId: input.session.stableUserId,
			pkgUsername: input.session.username,
			...(frame && { frame }),
			app: slug,
			issuedAt: now,
			expiresAt: input.expiresAt,
			...(credential ? { credential, host } : {}),
		} satisfies StoredPackageAppSession),
		{ ...visitCookieOptions(input.secure, !!frame), maxAge },
	)
	if (!frame) return [setCookie]
	const replaced = frameCookieNames(
		input.request?.headers.get('Cookie') ?? '',
		appName,
	).filter((previous) => previous !== name)
	// Clear only the unpartitioned copy, after the partitioned write. An
	// engine that ignores Partitioned then retains no frame identity that
	// could be sent by a top-level app's own fetches.
	return [
		setCookie,
		await expireCookieHeader(cookie, {
			secure: true,
			sameSite: 'None',
			partitioned: false,
		}),
		...(await expireSessionCookies(input.env, replaced, input.secure, true)),
	]
}

async function expireSessionCookies(
	env: Env,
	names: Array<string>,
	secure: boolean,
	embedded: boolean,
) {
	return Promise.all(
		names.map(async (name) =>
			expireCookieHeader(
				await getNamedPackageAppSessionCookie(env, name, secure),
				visitCookieOptions(secure, embedded),
			),
		),
	)
}

/** Clears the per-app session cookie for `slug`. */
export async function destroyPackageAppSessionCookie(input: {
	env: Env
	slug: string
	secure: boolean
	frameRequest?: Request
}): Promise<Array<string>> {
	const appName = await packageAppSessionCookieName(input.slug, input.secure)
	const names = input.frameRequest
		? frameCookieNames(input.frameRequest.headers.get('Cookie') ?? '', appName)
		: [appName]
	return expireSessionCookies(
		input.env,
		names,
		input.secure,
		!!input.frameRequest,
	)
}

function parseStoredPackageAppSession(
	stored: unknown,
	now: number,
	expectedSlug: string,
	url: URL,
	embedded: boolean,
): ParsedPackageAppSession | null {
	if (!stored || typeof stored !== 'string') return null
	try {
		const parsed: unknown = JSON.parse(stored)
		if (!isStoredPackageAppSession(parsed)) return null
		if (parsed.app !== expectedSlug) return null
		if (parsed.frame?.origin !== (embedded ? url.origin : undefined))
			return null
		if (parsed.credential && parsed.host !== url.host.toLowerCase()) return null
		if (parsed.expiresAt <= now) {
			return null
		}
		return {
			session: {
				stableUserId: parsed.stableUserId,
				username: parsed.pkgUsername,
				...(parsed.frame && { frame: parsed.frame }),
				...(parsed.credential
					? { credential: parsed.credential, host: parsed.host }
					: {}),
			},
			issuedAt: parsed.issuedAt,
			expiresAt: parsed.expiresAt,
		}
	} catch {
		return null
	}
}

function cookieHeaderHasName(cookieHeader: string, name: string) {
	return cookieHeader.split(';').some((cookie) => {
		const separator = cookie.indexOf('=')
		return separator >= 0 && cookie.slice(0, separator).trim() === name
	})
}

/** The first hosted document is loaded by Kody's same-origin wrapper. */
export function isFrameFromKody(request: Request, env: Env) {
	return (
		request.headers.get('Sec-Fetch-Dest') === 'iframe' &&
		request.headers.get('Referer') === getAppBaseUrl({ env }) + '/'
	)
}

// Only the Kody wrapper may start a cross-site document load. The app
// itself can then navigate, fetch assets and submit forms on its own origin.
function isFrameVisitRequest(request: Request, env: Env) {
	const dest = request.headers.get('Sec-Fetch-Dest')
	if (dest === 'document') return false
	if (request.headers.get('Sec-Fetch-Site') === 'same-origin') return true
	if (dest === 'iframe') return isFrameFromKody(request, env)
	// Some WebSocket clients send Origin without Fetch Metadata.
	return request.headers.get('Origin') === new URL(request.url).origin
}

type SessionRead = {
	request: Request
	env: Env
	/** Package leaf whose per-app session should be read. */
	slug: string
	now?: number
}

/** Verify signatures and host bindings. Only readPackageAppSession checks revocation. */
async function parsePackageAppSessions(
	input: SessionRead,
	purpose: 'read' | 'logout',
) {
	const cookieHeader = input.request.headers.get('Cookie') ?? ''
	if (!cookieHeader && purpose === 'read')
		return { embedded: false, sessions: [] }

	// Only the names for this request's scheme. On HTTPS the `__Host-` prefix
	// is what stops a sibling subdomain from tossing a `Domain`-wide cookie;
	// the unprefixed hashed names exist only for plain-HTTP local dev.
	const secure = isSecureRequest(input.request)
	const slug = input.slug.trim().toLowerCase()
	const appCookieName = await packageAppSessionCookieName(slug, secure)
	// The frame handoff replaced the visit for the active Kody account.
	// An ordinary browser session on this host may belong to someone else.
	const hasBrowserCookie = cookieHeaderHasName(cookieHeader, appCookieName)
	const frames = frameCookieNames(cookieHeader, appCookieName)
	// When only a ticket remains, an iframe logout must still clear the
	// frame's ticket and leave the ordinary browser session alone.
	const iframe = input.request.headers.get('Sec-Fetch-Dest') === 'iframe'
	const embedded =
		isFrameFromKody(input.request, input.env) ||
		(isFrameVisitRequest(input.request, input.env) &&
			((iframe && purpose === 'logout') ||
				(frames.length > 0 && (!hasBrowserCookie || iframe))))
	const names = embedded ? frames : hasBrowserCookie ? [appCookieName] : []
	const now = input.now ?? Date.now()
	const sessions: Array<ParsedPackageAppSession> = []
	for (const name of names) {
		const appCookie = await getNamedPackageAppSessionCookie(
			input.env,
			name,
			secure,
		)
		const parsed = parseStoredPackageAppSession(
			await appCookie.parse(cookieHeader),
			now,
			slug,
			new URL(input.request.url),
			embedded,
		)
		if (!parsed) continue
		if (
			parsed.session.frame &&
			name !== (await frameCookieName(appCookieName, parsed.session.frame))
		)
			continue
		sessions.push(parsed)
	}
	return { embedded, sessions }
}

/** Select the cookies to clear even if the visit has ended. Never authorizes access. */
export function readPackageAppSessionsForLogout(input: SessionRead) {
	return parsePackageAppSessions(input, 'logout')
}

export async function readPackageAppSession(
	input: SessionRead,
): Promise<ParsedPackageAppSession | null> {
	const { sessions } = await parsePackageAppSessions(input, 'read')
	let live: ParsedPackageAppSession | null = null
	for (const parsed of sessions) {
		if (await isPackageAppFrameRevoked(input.env, parsed.session)) continue
		// A fresh handoff resolves ambiguity. Never pick an account by header order.
		if (live) return null
		live = parsed
	}
	return live
}
