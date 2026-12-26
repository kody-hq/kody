import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { createCookie } from 'remix/cookie'
import { maxBrowserAccounts } from '#universal/account-switching.ts'
import {
	getAuthSessionCookieName,
	getAuthSessionExpiresAtMs,
	isSecureRequest,
	isStoredAuthSession,
	readParsedAuthSession,
	type AuthSession,
} from '#app/auth-session.ts'

const intentLifetimeSeconds = 600

export type BackgroundAccount = AuthSession & {
	issuedAt: number
	lastActiveAt: number
	sid?: string
}

function browserCookie(name: string, request: Request, secret: string) {
	const secure = isSecureRequest(request)
	return createCookie(secure ? `__Host-${name}` : name, {
		httpOnly: true,
		path: '/',
		sameSite: 'Lax',
		secure,
		secrets: [secret],
	})
}

function cookieHeader(request: Request) {
	return request.headers.get('Cookie') ?? ''
}

function readJson(value: unknown): unknown {
	if (typeof value !== 'string') return null
	try {
		return JSON.parse(value)
	} catch {
		return null
	}
}

export async function readAccountPicker(request: Request, secret: string) {
	const cookie = browserCookie('kody_accounts', request, secret)
	const stored = readJson(await cookie.parse(cookieHeader(request)))
	// Older browsers have a signed array without a picker ID.
	let rows = stored
	let id: string | undefined
	if (stored && typeof stored === 'object' && 'accounts' in stored) {
		if (!('id' in stored) || typeof stored.id !== 'string' || !stored.id)
			return null
		id = stored.id
		rows = stored.accounts
	}
	if (!Array.isArray(rows) || rows.length >= maxBrowserAccounts) return null
	const accounts: Array<BackgroundAccount> = []
	for (const row of rows) {
		if (
			!isStoredAuthSession(row) ||
			typeof row.issuedAt !== 'number' ||
			!('lastActiveAt' in row) ||
			typeof row.lastActiveAt !== 'number' ||
			!Number.isFinite(row.lastActiveAt) ||
			accounts.some((entry) => entry.stableUserId === row.stableUserId)
		)
			return null
		accounts.push({
			stableUserId: row.stableUserId,
			email: row.email,
			rememberMe: row.rememberMe === true,
			issuedAt: row.issuedAt,
			lastActiveAt: row.lastActiveAt,
			...(row.sid ? { sid: row.sid } : {}),
		})
	}
	return { accounts, id }
}

export async function readBackgroundAccounts(request: Request, secret: string) {
	return (await readAccountPicker(request, secret))?.accounts ?? []
}

// A credential sign-in can use a saved list without changing its contents.
// Rotate only the claim for that list. An older response cannot overwrite
// accounts saved in the meantime or change the claim for a different list.
export async function readPickerClaim(request: Request, secret: string) {
	const picker = await readAccountPicker(request, secret)
	if (!picker?.accounts[0]) return null
	const listId =
		picker.id ?? (await sha256Base64Url(JSON.stringify(picker.accounts)))
	const revision = readJson(
		await browserCookie('kody_picker_revision', request, secret).parse(
			cookieHeader(request),
		),
	)
	const id =
		revision &&
		typeof revision === 'object' &&
		'listId' in revision &&
		revision.listId === listId &&
		'id' in revision &&
		typeof revision.id === 'string' &&
		revision.id
			? revision.id
			: listId
	return {
		id,
		listId,
		personId: picker.accounts[0].stableUserId,
		expiresAt: Math.max(...picker.accounts.map(getAuthSessionExpiresAtMs)),
	}
}

export function advancePickerClaim(
	request: Request,
	secret: string,
	picker: { listId: string; expiresAt: number },
) {
	const maxAge = Math.max(0, Math.ceil((picker.expiresAt - Date.now()) / 1000))
	return browserCookie('kody_picker_revision', request, secret).serialize(
		JSON.stringify({ listId: picker.listId, id: crypto.randomUUID() }),
		{ maxAge },
	)
}

export async function writeBackgroundAccounts(
	request: Request,
	secret: string,
	rows: ReadonlyArray<BackgroundAccount>,
	now = Date.now(),
) {
	const accounts = rows.filter(
		(entry) => getAuthSessionExpiresAtMs(entry) > now,
	)
	if (
		accounts.length >= maxBrowserAccounts ||
		new Set(accounts.map((entry) => entry.stableUserId)).size !==
			accounts.length
	)
		throw new Error('Invalid background account count.')
	const cookie = browserCookie('kody_accounts', request, secret)
	const maxAge = Math.ceil(
		Math.max(
			0,
			...accounts.map((entry) => getAuthSessionExpiresAtMs(entry) - now),
		) / 1000,
	)
	if (!maxAge) return cookie.serialize('', { maxAge: 0, expires: new Date(0) })
	return cookie.serialize(
		JSON.stringify({
			id: crypto.randomUUID(),
			accounts: accounts.map((entry) => ({ ...entry, v: 2 })),
		}),
		{ maxAge },
	)
}

async function sessionFingerprint(request: Request) {
	const header = cookieHeader(request)
	const name = getAuthSessionCookieName(
		isSecureRequest(request),
		header.includes('kody_session_retry_')
			? (await readParsedAuthSession(request))?.generation
			: 0,
	)
	const raw =
		new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(header)?.[1] ??
		new RegExp(`(?:^|;\\s*)${name}_renewal=([^;]+)`).exec(header)?.[1]
	return raw ? sha256Base64Url(raw) : null
}

export async function writeAddAccountIntent(
	request: Request,
	secret: string,
	personId: string,
	now = Date.now(),
) {
	const fingerprint = await sessionFingerprint(request)
	if (!fingerprint) throw new Error('An active account is required.')
	return browserCookie('kody_add_account', request, secret).serialize(
		JSON.stringify({
			personId,
			fingerprint,
			expiresAt: now + intentLifetimeSeconds * 1000,
		}),
		{ maxAge: intentLifetimeSeconds },
	)
}

export function hasAddAccountIntent(request: Request) {
	return /(?:^|;\s*)(?:__Host-)?kody_add_account=/.test(cookieHeader(request))
}

export async function readAddAccountIntent(
	request: Request,
	secret: string,
	personId: string,
	now = Date.now(),
) {
	const cookie = browserCookie('kody_add_account', request, secret)
	const value = readJson(await cookie.parse(cookieHeader(request)))
	if (!value || typeof value !== 'object') return false
	const fingerprint = await sessionFingerprint(request)
	// Stateless cookie clearing cannot stop two concurrent requests with the same valid intent.
	return (
		'personId' in value &&
		value.personId === personId &&
		'expiresAt' in value &&
		typeof value.expiresAt === 'number' &&
		value.expiresAt > now &&
		'fingerprint' in value &&
		fingerprint !== null &&
		value.fingerprint === fingerprint
	)
}

export async function clearAddAccountIntent(request: Request, secret: string) {
	return browserCookie('kody_add_account', request, secret).serialize('', {
		maxAge: 0,
		expires: new Date(0),
	})
}

const switchMarkerLifetimeSeconds = 45

// A dropped response can leave a retired cookie in the browser. Only a new
// visit to the sign-in page can start another attempt from that same state.
// This cookie carries no account permissions and never replaces kody_session.
export async function readAccountChangeAttempt(
	request: Request,
	secret: string,
	source: string,
) {
	if (!cookieHeader(request).includes('kody_account_retry=')) return 0
	const value = readJson(
		await browserCookie('kody_account_retry', request, secret).parse(
			cookieHeader(request),
		),
	)
	return value &&
		typeof value === 'object' &&
		'source' in value &&
		value.source === source &&
		'attempt' in value &&
		typeof value.attempt === 'number' &&
		Number.isSafeInteger(value.attempt) &&
		value.attempt > 0 &&
		'expiresAt' in value &&
		typeof value.expiresAt === 'number' &&
		value.expiresAt > Date.now()
		? value.attempt
		: 0
}

export async function writeAccountChangeAttempt(
	request: Request,
	secret: string,
	source: string,
	attempt: number,
) {
	// Concurrent sign-in pages must offer the same next attempt.
	return browserCookie('kody_account_retry', request, secret).serialize(
		JSON.stringify({
			source,
			attempt,
			expiresAt: Date.now() + intentLifetimeSeconds * 1000,
		}),
		{ maxAge: intentLifetimeSeconds },
	)
}

export function writeAccountSwitchMarker(
	request: Request,
	secret: string,
	sessionId: string | null,
) {
	return browserCookie('kody_account_switch', request, secret).serialize(
		JSON.stringify({
			sessionId,
			eventId: crypto.randomUUID(),
			expiresAt: Date.now() + switchMarkerLifetimeSeconds * 1000,
		}),
		{ maxAge: switchMarkerLifetimeSeconds },
	)
}

export async function readAccountSwitchMarker(
	request: Request,
	secret: string,
	sessionId: string | null,
) {
	if (!hasAccountSwitchMarker(request)) return null
	const value = readJson(
		await browserCookie('kody_account_switch', request, secret).parse(
			cookieHeader(request),
		),
	)
	if (!value || typeof value !== 'object') return null
	return 'sessionId' in value &&
		value.sessionId === sessionId &&
		'expiresAt' in value &&
		typeof value.expiresAt === 'number' &&
		value.expiresAt > Date.now() &&
		'eventId' in value &&
		typeof value.eventId === 'string'
		? value.eventId
		: null
}

export function hasAccountSwitchMarker(request: Request) {
	return /(?:^|;\s*)(?:__Host-)?kody_account_switch=/.test(
		cookieHeader(request),
	)
}

export function clearAccountSwitchMarker(request: Request, secret: string) {
	return browserCookie('kody_account_switch', request, secret).serialize('', {
		maxAge: 0,
		expires: new Date(0),
	})
}
