import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	maxBrowserAccounts,
	type AccountPickerData,
	type AccountPickerRow,
} from '#universal/account-switching.ts'
import {
	clearPreviousAuthCookies,
	createAuthSessionId,
	getAuthSessionExpiresAtMs,
	getAuthSessionId,
	isAuthSessionExpired,
	isSecureRequest,
	remainingAuthCookieSeconds,
	restoreAuthCookie,
	setAuthSessionSecret,
	type AuthSession,
	type ParsedAuthSession,
} from '#app/auth-session.ts'
import {
	browserAccountChangedMessage,
	endBrowserAccountActivation,
	isAuthSessionRevoked,
	replaceBrowserSession,
	revokeAllBrowserSessions,
	revokeRequestAuthSession,
} from '#app/auth-session-revocation.ts'
import {
	advancePickerClaim,
	clearAddAccountIntent,
	hasAddAccountIntent,
	readAddAccountIntent,
	readBackgroundAccounts,
	writeAddAccountIntent,
	writeAccountSwitchMarker,
	writeVisitAccounts,
	type BackgroundAccount,
} from '#app/account-switch-cookies.ts'
import { buildUserAvatarUrl } from '#app/community-public.ts'
import {
	isSessionInvalidatedByStoredPasswordChange,
	loadResolvedRequestAuth,
	readLiveAuthSession,
} from '#app/request-auth-cache.ts'
import {
	resolveDisplayName,
	resolveStoredDisplayName,
	normalizeUsername,
	getUsernameFormatValidationError,
} from '#worker/identity/username.ts'
import {
	loadOrgBindingForPerson,
	PersonalOrgBindingMissingError,
} from '#worker/orgs/repo.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import { checkAuthRateLimit } from '#app/rate-limit.ts'

type AccountUser = {
	stable_user_id: string
	email: string
	username: string
	display_name: string | null
	avatar_key: string | null
	deleted_at: string | null
	deleting_at: string | null
	suspended_at: string | null
	password_changed_at: string | null
}

export function parseAccountHint(values: Array<string>) {
	if (values.length !== 1) return null
	const value = values[0]!
	if (/^[a-f0-9]{64}$/.test(value)) return { kind: 'id' as const, value }
	const username = normalizeUsername(value)
	return getUsernameFormatValidationError(username)
		? null
		: { kind: 'username' as const, value: username }
}

function accountFromVisit(parsed: ParsedAuthSession | null) {
	if (!parsed?.issuedAt) return null
	return {
		...parsed.session,
		issuedAt: parsed.issuedAt,
		lastActiveAt: Date.now(),
		sid: parsed.sessionId ?? undefined,
		...(parsed.activationId && { activationId: parsed.activationId }),
	}
}

async function readActive(request: Request, env: Env) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const { parsed } = await readLiveAuthSession(request, env)
	const current = accountFromVisit(parsed)
	if (!current) return null
	const users = await loadAccountUsers(env, [current])
	return users.has(current.stableUserId) ? current : null
}

async function loadAccountUsers(
	env: Env,
	accounts: ReadonlyArray<BackgroundAccount>,
) {
	if (!accounts.length) return new Map<string, AccountUser>()
	const ids = [...new Set(accounts.map((account) => account.stableUserId))]
	const { results } = await env.APP_DB.prepare(
		`SELECT stable_user_id, email, username, display_name, avatar_key,
		        deleted_at, deleting_at, suspended_at, password_changed_at
		   FROM users WHERE deleted_at IS NULL AND stable_user_id IN (${ids.map(() => '?').join(', ')})`,
	)
		.bind(...ids)
		.all<AccountUser>()
	return new Map(
		results
			.filter(
				(user) => !user.deleted_at && !user.deleting_at && !user.suspended_at,
			)
			.map((user) => [user.stable_user_id, user]),
	)
}

function sessionKey(entry: BackgroundAccount) {
	return {
		personId: entry.stableUserId,
		sessionId: getAuthSessionId(entry.issuedAt, entry.sid),
	}
}

function savedAccountVisit(entry: BackgroundAccount, user: AccountUser) {
	return {
		account: { ...entry, email: user.email },
		replacement: {
			...sessionKey(entry),
			activationId: createAuthSessionId(),
			savedAccount: {
				passwordChangedAt: user.password_changed_at,
				expiresAt: getAuthSessionExpiresAtMs(entry),
				email: user.email,
				username: user.username,
			},
		},
	}
}

async function isReady(env: Env, entry: BackgroundAccount, user: AccountUser) {
	return (
		remainingAuthCookieSeconds(entry) > 0 &&
		!isSessionInvalidatedByStoredPasswordChange({
			issuedAt: entry.issuedAt,
			storedPasswordChangedAt: user.password_changed_at,
		}) &&
		!(await isAuthSessionRevoked(env.APP_DB, sessionKey(entry)))
	)
}

async function canActivate(
	env: Env,
	entry: BackgroundAccount,
	user: AccountUser | undefined,
) {
	if (!user || !(await isReady(env, entry, user))) return false
	try {
		await loadOrgBindingForPerson(env.APP_DB, entry.stableUserId)
		return true
	} catch (error) {
		if (error instanceof PersonalOrgBindingMissingError) return false
		throw error
	}
}

function requireExpectedActor(
	current: BackgroundAccount | null,
	expectedActor: string | null,
) {
	if ((current?.stableUserId ?? null) !== expectedActor) {
		throw new Error(browserAccountChangedMessage)
	}
}

export async function loadBrowserAccountPicker(
	request: Request,
	env: Env,
): Promise<AccountPickerData> {
	const [current, background] = await Promise.all([
		readActive(request, env),
		readBackgroundAccounts(request, env.COOKIE_SECRET),
	])
	const indexed = [
		...(current ? [{ entry: current, index: -1 }] : []),
		...background
			.map((entry, index) => ({ entry, index }))
			.filter(({ entry }) => entry.stableUserId !== current?.stableUserId)
			.sort((a, b) => b.entry.lastActiveAt - a.entry.lastActiveAt),
	]
	const users = await loadAccountUsers(
		env,
		indexed.map(({ entry }) => entry),
	)
	const rows = await Promise.all(
		indexed.map(async ({ entry, index }): Promise<AccountPickerRow | null> => {
			const user = users.get(entry.stableUserId)
			if (!user) return null
			const status =
				index < 0
					? 'current'
					: (await isReady(env, entry, user))
						? 'ready'
						: 'sign-in-again'
			return {
				index,
				targetId: entry.stableUserId,
				status,
				name: resolveStoredDisplayName(
					user.display_name,
					resolveDisplayName(user),
				),
				username: user.username,
				avatarUrl: buildUserAvatarUrl({
					username: user.username,
					avatarKey: user.avatar_key,
				}),
			}
		}),
	)
	return {
		expectedActor: current?.stableUserId ?? null,
		rows: rows.filter((row) => row !== null),
	}
}

export async function switchBrowserAccount(
	request: Request,
	env: Env,
	expectedActor: string | null,
	index: number,
	targetId: string,
	link?: { selection: string; destination: string },
) {
	const current = await readActive(request, env)
	requireExpectedActor(current, expectedActor)
	const background = await readBackgroundAccounts(request, env.COOKIE_SECRET)
	const target = background[index]
	if (
		!target ||
		target.stableUserId !== targetId ||
		target.stableUserId === current?.stableUserId
	)
		throw new Error('This account is no longer available.')
	// Another tab can sign back into the same account while the prompt is open.
	if (
		link &&
		(!current ||
			(await accountLinkSelection(current, target, link.destination)) !==
				link.selection)
	)
		throw new Error(browserAccountChangedMessage)
	const users = await loadAccountUsers(env, background)
	const user = users.get(target.stableUserId)
	if (!user || !(await canActivate(env, target, user)))
		throw new Error('Sign in again to use this account.')
	const cookies = await publishBrowserAccountSwitch(
		request,
		env,
		current,
		background,
		target,
		user,
		users,
	)
	if (cookies === 'stale') throw new Error(browserAccountChangedMessage)
	if (!cookies) throw new Error('Sign in again to use this account.')
	return cookies
}

async function publishBrowserAccountSwitch(
	request: Request,
	env: Env,
	current: BackgroundAccount | null,
	background: Array<BackgroundAccount>,
	target: BackgroundAccount,
	user: AccountUser,
	users: Map<string, AccountUser>,
) {
	const now = Date.now()
	if (remainingAuthCookieSeconds(target, now) <= 0) return null
	const remaining = background.filter(
		(entry) =>
			entry.stableUserId !== target.stableUserId &&
			entry.stableUserId !== current?.stableUserId &&
			users.has(entry.stableUserId),
	)
	const { account, replacement } = savedAccountVisit(target, user)
	const result = await endBrowserAccountActivation(request, env, {
		includePicker: true,
		replacement,
	})
	if (result.status === 'stale') return 'stale'
	const { activationId } = replacement
	return [
		await restoreAuthCookie(
			account,
			isSecureRequest(request),
			now,
			activationId,
			result,
		),
		...(await clearPreviousAuthCookies(request, result.generation)),
		// With no previous account to save, the list need not change. The
		// picker already hides its active account. A late response must not
		// erase the only copy of that account after sign-in recovery.
		...(result.picker
			? [await advancePickerClaim(request, env.COOKIE_SECRET, result.picker)]
			: await writeVisitAccounts(
					request,
					env.COOKIE_SECRET,
					result,
					activationId,
					current ? [current, ...remaining] : undefined,
				)),
		await clearAddAccountIntent(request, env.COOKIE_SECRET),
	]
}

// Keep account identifiers out of the confirmation URL. This only selects
// a row for display. The normal picker POST still authorizes the change.
function accountLinkSelection(
	current: BackgroundAccount,
	target: BackgroundAccount,
	destination: string,
) {
	return sha256Base64Url(
		JSON.stringify([
			current.activationId ?? sessionKey(current).sessionId,
			current.stableUserId,
			sessionKey(target),
			destination,
		]),
	)
}

export async function loadAccountLinkChoice(
	request: Request,
	env: Env,
	selection: string,
	destination: string,
) {
	const current = await readActive(request, env)
	if (!current) return null
	const accounts = await readBackgroundAccounts(request, env.COOKIE_SECRET)
	for (const [index, target] of accounts.entries()) {
		if (
			(await accountLinkSelection(current, target, destination)) !== selection
		)
			continue
		const users = await loadAccountUsers(env, [current, target])
		const actor = users.get(current.stableUserId)
		const user = users.get(target.stableUserId)
		if (!actor || !user || !(await canActivate(env, target, user))) return null
		return {
			currentUsername: actor.username,
			targetUsername: user.username,
			choice: {
				expectedActor: current.stableUserId,
				index,
				targetId: target.stableUserId,
				link: { selection, destination },
			},
		}
	}
	return null
}

export async function switchToHintedBrowserAccount(
	request: Request,
	env: Env,
	hint: NonNullable<ReturnType<typeof parseAccountHint>>,
	link: { confirmSwitch: boolean; allowSignIn: boolean; destination: string },
) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const { user: actor } = await loadResolvedRequestAuth(request, env)
	if (actor?.accountDeleting || actor?.accountSuspended) return []

	const [{ parsed }, background] = await Promise.all([
		readLiveAuthSession(request, env),
		readBackgroundAccounts(request, env.COOKIE_SECRET),
	])
	if (background.length === 0) return []
	const current = accountFromVisit(parsed)
	if (!current && !link.allowSignIn) return []
	if (
		current &&
		(hint.kind === 'id'
			? current.stableUserId
			: normalizeUsername(actor?.username)) === hint.value
	)
		return []

	const idTarget =
		hint.kind === 'id'
			? background.find((entry) => entry.stableUserId === hint.value)
			: undefined
	if (hint.kind === 'id' && !idTarget) return []
	const ip = getRequestIp(request) ?? 'unknown'
	const rateSession = current ?? idTarget ?? background[0]!
	const [ipLimit, sessionLimit] = await Promise.all([
		checkAuthRateLimit(env, `authuser:ip:${ip}`),
		checkAuthRateLimit(
			env,
			`authuser:session:${sessionKey(rateSession).sessionId}`,
		),
	])
	if (!ipLimit.allowed || !sessionLimit.allowed) return []

	const users = await loadAccountUsers(env, background)
	const target =
		idTarget ??
		background.find(
			(entry) =>
				entry.stableUserId !== current?.stableUserId &&
				normalizeUsername(users.get(entry.stableUserId)?.username) ===
					hint.value,
		)
	const user = target ? users.get(target.stableUserId) : undefined
	if (!target || !user || !(await canActivate(env, target, user))) return []
	if (current && link.confirmSwitch) {
		return {
			switchAccount: await accountLinkSelection(
				current,
				target,
				link.destination,
			),
		}
	}
	const cookies = await publishBrowserAccountSwitch(
		request,
		env,
		current,
		background,
		target,
		user,
		users,
	)
	if (!cookies || cookies === 'stale') return []
	return [
		...cookies,
		await writeAccountSwitchMarker(
			request,
			env.COOKIE_SECRET,
			sessionKey(target).sessionId,
		),
	]
}

// A switch in another tab already chose the replacement. End the signed
// family without promoting an account or clearing the replacement cookie.
async function signOutPreviousAccount(request: Request, env: Env) {
	await revokeRequestAuthSession(request, env)
	return { location: '/login', cookies: [] }
}

export async function signOutBrowserAccount(
	request: Request,
	env: Env,
	expectedActor: string | null,
	all: boolean,
) {
	const current = await readActive(request, env)
	if (!current && expectedActor !== null) {
		const auth = await loadResolvedRequestAuth(request, env)
		if (!auth.visitEnded || auth.sessionUserId !== expectedActor)
			throw new Error(browserAccountChangedMessage)
		if (!all) return signOutPreviousAccount(request, env)
	} else requireExpectedActor(current, expectedActor)
	if (all) {
		const { hadSession, clearDevice } = await revokeAllBrowserSessions(
			request,
			env,
		)
		return {
			location: '/login',
			cookies: [
				...(hadSession ? await clearPreviousAuthCookies(request) : []),
				...(clearDevice ? [clearDevice] : []),
				...(await writeVisitAccounts(
					request,
					env.COOKIE_SECRET,
					{ generation: 0 },
					null,
					[],
				)),
				await clearAddAccountIntent(request, env.COOKIE_SECRET),
			],
		}
	}
	const background = await readBackgroundAccounts(request, env.COOKIE_SECRET)
	const users = await loadAccountUsers(env, background)
	const remaining = background
		.filter(
			(entry) =>
				entry.stableUserId !== current?.stableUserId &&
				users.has(entry.stableUserId),
		)
		.sort((a, b) => b.lastActiveAt - a.lastActiveAt)
	let promoted: ReturnType<typeof savedAccountVisit> | undefined
	for (const entry of remaining) {
		const user = users.get(entry.stableUserId)
		if (user && (await canActivate(env, entry, user))) {
			promoted = savedAccountVisit(entry, user)
			break
		}
	}
	// Signing out can promote a saved account. Record that visit alongside
	// the sign-outs so a retry can retire it if this response goes missing.
	const signOut = {
		includePicker: true,
		signOut: current ? [sessionKey(current)] : [],
	}
	let result = await endBrowserAccountActivation(request, env, {
		...signOut,
		replacement: promoted?.replacement,
	})
	if (result.status === 'stale' && promoted) {
		// If the saved account changed, still honor sign-out. The same
		// source check protects a switch that already won in another tab.
		promoted = undefined
		result = await endBrowserAccountActivation(request, env, signOut)
	}
	if (result.status === 'stale') {
		if (current) return signOutPreviousAccount(request, env)
		throw new Error(browserAccountChangedMessage)
	}
	// The database may have committed before the saved cookie ran out of
	// time. Decide the landing page and cookie lifetime at the same instant.
	const restoreAt = Date.now()
	if (promoted && remainingAuthCookieSeconds(promoted.account, restoreAt) <= 0)
		promoted = undefined
	const restored = promoted
		? await restoreAuthCookie(
				promoted.account,
				isSecureRequest(request),
				restoreAt,
				promoted.replacement.activationId,
				result,
			)
		: null
	const otherAccounts = remaining.filter(
		(entry) => entry.stableUserId !== promoted?.account.stableUserId,
	)
	return {
		location: promoted ? '/account' : '/login',
		cookies: [
			...(restored ? [restored] : []),
			...(await clearPreviousAuthCookies(
				request,
				promoted ? result.generation : undefined,
			)),
			...(await writeVisitAccounts(
				request,
				env.COOKIE_SECRET,
				result,
				promoted?.replacement.activationId ?? null,
				otherAccounts,
			)),
			await clearAddAccountIntent(request, env.COOKIE_SECRET),
		],
	}
}

export async function startBrowserAccountAdd(
	request: Request,
	env: Env,
	expectedActor: string,
	reauthIndex: number | undefined,
) {
	const current = await readActive(request, env)
	requireExpectedActor(current, expectedActor)
	if (!current) throw new Error('Sign in to add an account.')
	const picker = await loadBrowserAccountPicker(request, env)
	if (reauthIndex === undefined && picker.rows.length >= maxBrowserAccounts) {
		throw new Error('Sign out of an account before adding another.')
	}
	if (
		reauthIndex !== undefined &&
		!picker.rows.some(
			(row) => row.index === reauthIndex && row.status === 'sign-in-again',
		)
	)
		throw new Error('This account is no longer available.')
	return writeAddAccountIntent(request, env.COOKIE_SECRET, current.stableUserId)
}

export async function browserAccountAddState(request: Request, env: Env) {
	if (!hasAddAccountIntent(request)) return 'absent'
	const current = await readActive(request, env)
	if (!current) return 'invalid'
	return (await readAddAccountIntent(
		request,
		env.COOKIE_SECRET,
		current.stableUserId,
	))
		? 'valid'
		: 'invalid'
}

export class BrowserAccountAddError extends Error {}

export async function withBrowserAccountAdd<
	T extends { status: number; headers: Headers },
>(
	request: Request,
	env: Env,
	specifiedAdd: boolean,
	operation: (adding: boolean) => Promise<T>,
) {
	const state = await browserAccountAddState(request, env)
	const endAttempt = () => clearAddAccountIntent(request, env.COOKIE_SECRET)
	if (state === 'invalid' || (specifiedAdd && state !== 'valid')) {
		return {
			data: {
				ok: false as const,
				error: 'This add-account attempt expired. Start again.',
			},
			status: 409,
			headers: new Headers({ 'Set-Cookie': await endAttempt() }),
		}
	}
	try {
		const result = await operation(state === 'valid')
		if (state === 'valid' && result.status >= 400) {
			result.headers.append('Set-Cookie', await endAttempt())
		}
		return result
	} catch (error) {
		if (!(error instanceof BrowserAccountAddError)) throw error
		return {
			data: { ok: false as const, error: error.message },
			status: 409,
			headers: new Headers({ 'Set-Cookie': await endAttempt() }),
		}
	}
}

export async function issueBrowserSession(
	request: Request,
	env: Env,
	session: AuthSession,
	options: { issuedAt?: number; ignoreAddIntent?: boolean } = {},
) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const cookies: Array<string> = []
	let savedAccounts: Array<BackgroundAccount> | undefined
	const state = options.ignoreAddIntent
		? 'absent'
		: await browserAccountAddState(request, env)
	if (state === 'invalid')
		throw new BrowserAccountAddError(
			'This add-account attempt expired. Start again.',
		)
	if (state === 'valid') {
		const current = await readActive(request, env)
		if (!current)
			throw new BrowserAccountAddError(
				'This add-account attempt expired. Start again.',
			)
		const background = await readBackgroundAccounts(request, env.COOKIE_SECRET)
		const users = await loadAccountUsers(env, background)
		const remaining = background.filter(
			(entry) =>
				entry.stableUserId !== session.stableUserId &&
				entry.stableUserId !== current.stableUserId &&
				users.has(entry.stableUserId) &&
				!isAuthSessionExpired(entry),
		)
		if (session.stableUserId !== current.stableUserId)
			remaining.unshift(current)
		if (remaining.length >= maxBrowserAccounts)
			throw new BrowserAccountAddError(
				'Sign out of an account before adding another.',
			)
		savedAccounts = remaining
		cookies.push(await clearAddAccountIntent(request, env.COOKIE_SECRET))
	}
	const replacement = await replaceBrowserSession(request, env, session, {
		issuedAt: options.issuedAt,
		savedAccounts,
	})
	if (!replacement)
		throw new BrowserAccountAddError(browserAccountChangedMessage)
	return [...replacement, ...cookies]
}
