import {
	accountSwitchingFlag,
	maxBrowserAccounts,
	type AccountPickerData,
	type AccountPickerRow,
} from '#universal/account-switching.ts'
import {
	createAuthCookie,
	destroyAuthCookie,
	getAuthSessionId,
	isAuthSessionExpired,
	isSecureRequest,
	restoreAuthCookie,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import {
	prepareRevokedAuthSessionLookup,
	revokeAuthSessions,
} from '#app/auth-session-revocation.ts'
import {
	clearAddAccountIntent,
	hasAddAccountIntent,
	readAddAccountIntent,
	readBackgroundAccounts,
	writeAddAccountIntent,
	writeBackgroundAccounts,
	type BackgroundAccount,
} from '#app/account-switch-cookies.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { buildUserAvatarUrl } from '#app/community-public.ts'
import {
	isSessionInvalidatedByStoredPasswordChange,
	readLiveAuthSession,
} from '#app/request-auth-cache.ts'
import {
	evaluateFeatureFlag,
	isMissingFeatureFlagsTable,
} from '#worker/feature-flags/service.ts'
import {
	resolveDisplayName,
	resolveStoredDisplayName,
} from '#worker/identity/username.ts'
import {
	loadOrgBindingForPerson,
	PersonalOrgBindingMissingError,
} from '#worker/orgs/repo.ts'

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

export async function browserAccountSwitchingEnabled(env: Env) {
	try {
		return (await evaluateFeatureFlag(env.APP_DB, accountSwitchingFlag, null))
			.enabled
	} catch (error) {
		if (isMissingFeatureFlagsTable(error)) return false
		throw error
	}
}

async function readActive(request: Request, env: Env) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const { parsed } = await readLiveAuthSession(request, env)
	if (!parsed?.issuedAt) return null
	const current = {
		...parsed.session,
		issuedAt: parsed.issuedAt,
		lastActiveAt: Date.now(),
		sid: parsed.sessionId ?? undefined,
	}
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

async function isReady(env: Env, entry: BackgroundAccount, user: AccountUser) {
	return (
		!isAuthSessionExpired(entry) &&
		!isSessionInvalidatedByStoredPasswordChange({
			issuedAt: entry.issuedAt,
			storedPasswordChangedAt: user.password_changed_at,
		}) &&
		!(await runOnD1Primary(() =>
			prepareRevokedAuthSessionLookup(env.APP_DB, sessionKey(entry)).first(),
		))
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
		throw new Error('Your browser account changed. Reload and try again.')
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
	const users = await loadAccountUsers(env, background)
	const user = users.get(target.stableUserId)
	if (!user || !(await canActivate(env, target, user)))
		throw new Error('Sign in again to use this account.')
	const remaining = background.filter(
		(entry) =>
			entry.stableUserId !== target.stableUserId &&
			entry.stableUserId !== current?.stableUserId &&
			users.has(entry.stableUserId),
	)
	return [
		await restoreAuthCookie(
			{ ...target, email: user.email },
			isSecureRequest(request),
		),
		await writeBackgroundAccounts(
			request,
			env.COOKIE_SECRET,
			current ? [current, ...remaining] : remaining,
		),
		await clearAddAccountIntent(request, env.COOKIE_SECRET),
	]
}

export async function signOutBrowserAccount(
	request: Request,
	env: Env,
	expectedActor: string | null,
	all: boolean,
) {
	const current = await readActive(request, env)
	requireExpectedActor(current, expectedActor)
	const stored = await readBackgroundAccounts(request, env.COOKIE_SECRET)
	const background =
		all || !(await browserAccountSwitchingEnabled(env)) ? [] : stored
	await revokeAuthSessions(
		env.APP_DB,
		[...(current ? [current] : []), ...(all ? stored : [])].map(sessionKey),
	)
	const users = await loadAccountUsers(env, background)
	const remaining = background
		.filter(
			(entry) =>
				entry.stableUserId !== current?.stableUserId &&
				users.has(entry.stableUserId),
		)
		.sort((a, b) => b.lastActiveAt - a.lastActiveAt)
	for (const entry of remaining) {
		const user = users.get(entry.stableUserId)
		if (user && (await canActivate(env, entry, user))) {
			return {
				location: '/account',
				cookies: [
					await restoreAuthCookie(
						{ ...entry, email: user.email },
						isSecureRequest(request),
					),
					await writeBackgroundAccounts(
						request,
						env.COOKIE_SECRET,
						remaining.filter((account) => account !== entry),
					),
					await clearAddAccountIntent(request, env.COOKIE_SECRET),
				],
			}
		}
	}
	return {
		location: '/login',
		cookies: [
			await destroyAuthCookie(isSecureRequest(request)),
			await writeBackgroundAccounts(request, env.COOKIE_SECRET, []),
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
	if (!current || !(await browserAccountSwitchingEnabled(env))) return 'invalid'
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
	issuedAt = Date.now(),
) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const secure = isSecureRequest(request)
	const cookies = [await createAuthCookie(session, secure, issuedAt)]
	const state = await browserAccountAddState(request, env)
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
		cookies.push(
			await writeBackgroundAccounts(request, env.COOKIE_SECRET, remaining),
			await clearAddAccountIntent(request, env.COOKIE_SECRET),
		)
	}
	return cookies
}
