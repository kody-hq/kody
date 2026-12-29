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
	activationId?: string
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

function parsePicker(stored: unknown) {
	// Accept the object from the first version of the picker as well as
	// the signed arrays that Workers on either side of a rollback can read.
	let rows = stored
	let id: string | undefined
	if (stored && typeof stored === 'object' && 'accounts' in stored) {
		if (!('id' in stored) || typeof stored.id !== 'string' || !stored.id)
			return null
		id = stored.id
		rows = stored.accounts
	}
	if (!Array.isArray(rows) || rows.length >= maxBrowserAccounts) return null
	if (typeof rows[0]?.pickerId === 'string' && rows[0].pickerId)
		id = rows[0].pickerId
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
			...(row.activationId ? { activationId: row.activationId } : {}),
		})
	}
	const savedAt = rows[0]?.pickerSavedAt
	return {
		accounts,
		id,
		savedAt:
			typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : 0,
	}
}

const recoveryPrefix = 'kody_accounts_retry_'

function recoveryPickerNames(request: Request) {
	const header = cookieHeader(request)
	const names = new Set<string>()
	if (!header.includes(recoveryPrefix)) return names
	const prefix = isSecureRequest(request) ? '__Host-' : ''
	for (const pair of header.split(';')) {
		const name = pair.trimStart().split('=', 1)[0]!
		if (!name.startsWith(prefix + recoveryPrefix)) continue
		const slot = name.slice(prefix.length)
		if (/^[1-9]\d*$/.test(slot.slice(recoveryPrefix.length))) names.add(slot)
	}
	return names
}

async function readPickerCookie(
	request: Request,
	secret: string,
	name: string,
) {
	const cookie = browserCookie(name, request, secret)
	return readJson(await cookie.parse(cookieHeader(request)))
}

async function readAccountLists(request: Request, secret: string) {
	const shared = parsePicker(
		await readPickerCookie(request, secret, 'kody_accounts'),
	)
	const recovered = []
	for (const name of recoveryPickerNames(request)) {
		const saved = await readPickerCookie(request, secret, name)
		if (
			!saved ||
			typeof saved !== 'object' ||
			!('rows' in saved) ||
			!('visit' in saved) ||
			typeof saved.visit !== 'string'
		)
			continue
		const picker = parsePicker(saved.rows)
		if (picker)
			recovered.push({
				generation: Number(name.slice(recoveryPrefix.length)),
				visit: saved.visit,
				picker,
			})
	}
	return { shared, recovered }
}

export async function readAccountPicker(request: Request, secret: string) {
	const { shared, recovered } = await readAccountLists(request, secret)
	// An older Worker may have edited the shared list during rollback.
	if (!recovered.length || (shared && !shared.id)) return shared
	const visit = await readParsedAuthSession(request)
	if (visit?.generation) {
		const current = recovered.find(
			(list) =>
				list.generation === visit.generation &&
				list.visit === (visit.activationId ?? visit.sessionId),
		)
		if (current) return current.picker
	}
	// A remembered account can outlive the visit that saved it. Use the
	// signed save time, not the order in which the browser received replies.
	// An account still needs a fresh eligibility check before it can switch.
	let latest = shared
	let latestGeneration = 0
	const now = Date.now()
	for (const { picker, generation } of recovered) {
		if (latest && picker.savedAt < latest.savedAt) continue
		if (latest?.savedAt === picker.savedAt && generation <= latestGeneration)
			continue
		if (!picker.accounts.some((row) => getAuthSessionExpiresAtMs(row) > now))
			continue
		latest = picker
		latestGeneration = generation
	}
	return latest
}

// Every signed list can have a pending sign-in, even while the browser
// shows a different list or a newer active account.
export async function readAccountsForSignOut(request: Request, secret: string) {
	const { shared, recovered } = await readAccountLists(request, secret)
	const revision = await readPickerCookie(
		request,
		secret,
		'kody_picker_revision',
	)
	const accounts = []
	const claims = []
	for (const picker of [shared, ...recovered.map((list) => list.picker)]) {
		if (!picker) continue
		accounts.push(...picker.accounts)
		const claim = await pickerClaim(picker, revision)
		if (claim) claims.push(claim)
	}
	return { accounts, claims }
}

export async function readBackgroundAccounts(request: Request, secret: string) {
	return (await readAccountPicker(request, secret))?.accounts ?? []
}

// A credential sign-in can use a saved list without changing its contents.
// Rotate only the claim for that list. An older response cannot overwrite
// accounts saved in the meantime or change the claim for a different list.
export async function readPickerClaim(request: Request, secret: string) {
	const picker = await readAccountPicker(request, secret)
	return pickerClaim(
		picker,
		await readPickerCookie(request, secret, 'kody_picker_revision'),
	)
}

async function pickerClaim(
	picker: ReturnType<typeof parsePicker>,
	revision: unknown,
) {
	if (!picker?.accounts[0]) return null
	const listId =
		picker.id ?? (await sha256Base64Url(JSON.stringify(picker.accounts)))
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

function prepareAccountList(
	rows: ReadonlyArray<BackgroundAccount>,
	now: number,
	savedAt = now,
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
	const maxAge = Math.ceil(
		Math.max(
			0,
			...accounts.map((entry) => getAuthSessionExpiresAtMs(entry) - now),
		) / 1000,
	)
	// The earlier reader copies the account fields it knows from each row.
	// Keep the list ID on the first row so it can still read and edit this list.
	return {
		rows: accounts.map((entry, index) => ({
			...entry,
			v: 2,
			...(index === 0 && {
				pickerId: crypto.randomUUID(),
				pickerSavedAt: savedAt,
			}),
		})),
		maxAge,
	}
}

export async function writeBackgroundAccounts(
	request: Request,
	secret: string,
	rows: ReadonlyArray<BackgroundAccount>,
	now = Date.now(),
) {
	const list = prepareAccountList(rows, now)
	return serializeList(request, secret, 'kody_accounts', list.rows, list.maxAge)
}

function serializeList(
	request: Request,
	secret: string,
	name: string,
	value: unknown,
	maxAge: number,
) {
	const cookie = browserCookie(name, request, secret)
	return maxAge
		? cookie.serialize(JSON.stringify(value), { maxAge })
		: cookie.serialize('', { maxAge: 0, expires: new Date(0) })
}

// An ordinary sign-in leaves the shared list alone. When recovering from a
// missing response, keep the list alongside the new session cookie instead.
export async function writeVisitAccounts(
	request: Request,
	secret: string,
	{ generation, savedAt }: { generation: number; savedAt?: number },
	visit: string | null,
	changed?: ReadonlyArray<BackgroundAccount>,
) {
	const copy = generation && visit ? recoveryPrefix + generation : null
	// A normal sign-in may be using the only remaining saved list.
	if (!changed && !copy) return []
	const cookies: Array<string> = []
	const oldNames = recoveryPickerNames(request)
	const accounts = changed ?? (await readBackgroundAccounts(request, secret))
	const { rows, maxAge } = prepareAccountList(accounts, Date.now(), savedAt)
	if (changed)
		cookies.push(
			await serializeList(request, secret, 'kody_accounts', rows, maxAge),
		)
	if (copy && maxAge) {
		cookies.push(
			await serializeList(request, secret, copy, { visit, rows }, maxAge),
		)
		oldNames.delete(copy)
	}
	for (const name of oldNames)
		cookies.push(await serializeList(request, secret, name, null, 0))
	return cookies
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
