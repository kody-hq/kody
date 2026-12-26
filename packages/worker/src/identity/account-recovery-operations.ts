/**
 * soft-delete-read-filter: opt-out
 *
 * Reads soft-deleted people by design: a person who deleted their account
 * and signs in again inside the restore window is offered a restore.
 */
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
	brandPersonKeyedOwner,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	createAccountRecoveryCookie,
	destroyAccountRecoveryCookie,
	readAccountRecoverySession,
	type AccountRecoveryProof,
	type AccountRecoverySession,
} from '#app/account-recovery-session.ts'
import { isSecureRequest } from '#app/auth-session.ts'
import { completedAccountSignInPath } from '#universal/auth-form-errors.ts'
import {
	clearBrowserSessionForLogin,
	replaceBrowserSession,
} from '#app/auth-session-revocation.ts'
import {
	createVerifySessionCookie,
	setVerifySessionSecret,
} from '#app/verify-session.ts'
import { routes } from '#universal/routes.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
import { isTwoFactorEnabled } from '#worker/identity/two-factor.ts'
import { restoreUserAccount } from '#worker/orgs/soft-delete.ts'
import {
	isWithinSoftDeleteRestoreWindow,
	softDeleteRestoreDeadlineIso,
} from '#worker/soft-delete/window.ts'
import { authOperationResult } from './auth-operation-result.ts'
import {
	findSoftDeletedAccountById,
	isReleasedAccountEmail,
	releaseSoftDeletedAccounts,
} from './deleted-account-identity-release.ts'

type RestorableAccount = {
	id: number
	stableUserId: string
	email: string
	username: string
	deletedAt: string
	deletionDate: string
	emailVerified: boolean
}

type DeletedUserRow = {
	id: number
	stable_user_id: string | null
	email: string
	username: string
	deleted_at: string | null
	deleting_at: string | null
	email_verified_at: string | null
}

const deletedUserColumns = `id, stable_user_id, email, username, deleted_at, deleting_at, email_verified_at`

/**
 * A deleted account its owner can still restore: inside the 30-day window,
 * not being purged, and not superseded by a fresh signup.
 */
function toRestorableAccount(
	row: DeletedUserRow | null,
	now: Date,
): RestorableAccount | null {
	if (!row?.deleted_at || !row.stable_user_id || row.deleting_at) return null
	if (isReleasedAccountEmail(row.email)) return null
	if (!isWithinSoftDeleteRestoreWindow(row.deleted_at, now)) return null
	const deletionDate = softDeleteRestoreDeadlineIso(row.deleted_at)
	if (!deletionDate) return null
	return {
		id: row.id,
		stableUserId: row.stable_user_id,
		email: row.email,
		username: row.username,
		deletedAt: row.deleted_at,
		deletionDate,
		emailVerified: Boolean(row.email_verified_at),
	}
}

export async function findRestorableDeletedAccountById(
	db: D1Database,
	userId: number,
	now: Date = new Date(),
) {
	const row = await db
		.prepare(
			`SELECT ${deletedUserColumns} FROM users
			 WHERE id = ? AND deleted_at IS NOT NULL`,
		)
		.bind(userId)
		.first<DeletedUserRow>()
	return toRestorableAccount(row, now)
}

export async function findRestorableDeletedAccountByEmail(
	db: D1Database,
	email: string,
	now: Date = new Date(),
) {
	const row = await db
		.prepare(
			`SELECT ${deletedUserColumns} FROM users
			 WHERE email = ? AND deleted_at IS NOT NULL
			 ORDER BY id DESC LIMIT 1`,
		)
		.bind(email)
		.first<DeletedUserRow>()
	return toRestorableAccount(row, now)
}

/**
 * The cookies that send a proven sign-in for a deleted account to the
 * restore page. Any live session is dropped so nothing else stays reachable.
 */
export async function startAccountRecovery(input: {
	env: Env
	request: Request
	account: Pick<RestorableAccount, 'stableUserId' | 'deletedAt' | 'email'>
	proof: AccountRecoveryProof
	rememberMe?: boolean
}) {
	const secure = isSecureRequest(input.request)
	const clearSession = await clearBrowserSessionForLogin(
		input.request,
		input.env,
	)
	if (!clearSession) return null
	deferAuditEvent({
		db: auditDatabaseFromEnv(input.env),
		category: 'auth',
		action: 'account_recovery_offered',
		result: 'success',
		email: input.account.email,
		ip: getRequestIp(input.request) ?? undefined,
		path: new URL(input.request.url).pathname,
		reason: `proof=${input.proof}`,
	})
	return [
		await createAccountRecoveryCookie(
			input.env.COOKIE_SECRET,
			{
				stableUserId: input.account.stableUserId,
				deletedAt: input.account.deletedAt,
				proof: input.proof,
				rememberMe: input.rememberMe === true,
			},
			secure,
		),
		...clearSession,
	]
}

async function readRecovery(input: {
	env: Env
	request: Request
	now: Date
}): Promise<{
	session: AccountRecoverySession
	account: RestorableAccount
} | null> {
	const session = await readAccountRecoverySession(
		input.env.COOKIE_SECRET,
		input.request,
		input.now,
	)
	if (!session) return null
	const row = await input.env.APP_DB.prepare(
		`SELECT ${deletedUserColumns} FROM users
		 WHERE stable_user_id = ? AND deleted_at = ?`,
	)
		.bind(session.stableUserId, session.deletedAt)
		.first<DeletedUserRow>()
	const account = toRestorableAccount(row, input.now)
	return account ? { session, account } : null
}

export async function loadAccountRecoveryPage(input: {
	env: Env
	request: Request
	now?: Date
}) {
	const recovery = await readRecovery({
		...input,
		now: input.now ?? new Date(),
	})
	if (!recovery) {
		return {
			ok: false as const,
			redirectTo: routes.login.href(),
			clearCookie: await destroyAccountRecoveryCookie(
				input.env.COOKIE_SECRET,
				isSecureRequest(input.request),
			),
		}
	}
	return {
		ok: true as const,
		csrf: recovery.session.csrf,
		canStartNewAccount: recovery.session.proof === 'provider',
		email: recovery.account.email,
		username: recovery.account.username,
		deletionDate: recovery.account.deletionDate,
	}
}

const recoveryExpired = {
	ok: false as const,
	code: 'recovery_expired' as const,
	error: 'This restore link expired. Sign in again to restore your account.',
}

async function readRecoveryForAction(input: {
	env: Env
	request: Request
	body: Record<string, unknown>
	now: Date
}) {
	const recovery = await readRecovery(input)
	const csrf = typeof input.body.csrf === 'string' ? input.body.csrf : ''
	if (
		!recovery ||
		!csrf ||
		!(await timingSafeEqualString(csrf, recovery.session.csrf))
	) {
		return null
	}
	return recovery
}

/**
 * Restore the deleted account behind the recovery cookie, then sign the
 * person in the way their proof allows: a password or provider proof still
 * owes the two-factor code, a passkey already satisfied it.
 */
export async function restoreDeletedAccount(input: {
	env: Env
	request: Request
	body: Record<string, unknown>
	now?: Date
}) {
	const { env, request } = input
	const now = input.now ?? new Date()
	const secure = isSecureRequest(request)
	const clearRecovery = await destroyAccountRecoveryCookie(
		env.COOKIE_SECRET,
		secure,
	)
	const recovery = await readRecoveryForAction({ ...input, now })
	if (!recovery) {
		return authOperationResult(recoveryExpired, {
			status: 401,
			headers: { 'Set-Cookie': clearRecovery },
		})
	}
	const { account, session } = recovery
	const requestIp = getRequestIp(request) ?? undefined
	const path = new URL(request.url).pathname
	let restored = true
	try {
		await restoreUserAccount({
			env,
			userId: ownerIdFromStored(account.stableUserId),
			actorUserId: account.stableUserId,
			actorUsername: account.username,
			now,
		})
	} catch (error) {
		reportHandledError('restore-deleted-account-orgs', error)
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'account_restore',
			result: 'failure',
			email: account.email,
			ip: requestIp,
			path,
			reason: error instanceof Error ? error.message : 'unknown',
		})
		// The person comes back before their orgs do. When an org fails (the
		// free-org cap, say) the account is already live, so sign them in
		// rather than strand them between a dead cookie and a live account.
		const live = await env.APP_DB.prepare(
			`SELECT 1 AS live FROM users WHERE id = ? AND deleted_at IS NULL`,
		)
			.bind(account.id)
			.first<{ live: number }>()
		if (!live)
			return authOperationResult(
				{
					ok: false as const,
					code: 'restore_failed' as const,
					error:
						'This account can no longer be restored. Sign in again or contact support.',
				},
				{ status: 409, headers: { 'Set-Cookie': clearRecovery } },
			)
		restored = false
	}
	if (restored) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'account_restore',
			result: 'success',
			email: account.email,
			ip: requestIp,
			path,
			reason: `proof=${session.proof}`,
		})
	}

	const headers = new Headers()
	headers.append('Set-Cookie', clearRecovery)
	const stableUserId = brandPersonKeyedOwner(
		personIdFromStored(account.stableUserId),
	)
	if (
		session.proof !== 'passkey' &&
		(await isTwoFactorEnabled(env.APP_DB, account.id))
	) {
		setVerifySessionSecret(env.COOKIE_SECRET)
		headers.append(
			'Set-Cookie',
			await createVerifySessionCookie(
				{ stableUserId, email: account.email, rememberMe: session.rememberMe },
				secure,
			),
		)
		return authOperationResult(
			{ ok: true as const, redirectTo: routes.verify.href() },
			{ headers },
		)
	}
	const cookies = await replaceBrowserSession(request, env, {
		stableUserId,
		email: account.email,
		rememberMe: session.rememberMe,
	})
	if (!cookies)
		return authOperationResult(
			{
				ok: true as const,
				redirectTo: completedAccountSignInPath('account_restored_sign_in'),
			},
			{ headers },
		)
	for (const cookie of cookies) headers.append('Set-Cookie', cookie)
	await touchLastActiveAt(env.APP_DB, { stableUserId })
	return authOperationResult(
		{ ok: true as const, redirectTo: routes.account.href() },
		{ headers },
	)
}

/**
 * Leave the restore page without restoring. `startNewAccount` is for a
 * provider proof only: the provider identity is the same proof a fresh
 * provider signup gives, so the deleted account releases its email, handle,
 * and provider link and the next sign-in creates a new account. A password
 * or passkey proof goes through signup, which mails its own release link.
 */
export async function leaveAccountRecovery(input: {
	env: Env
	request: Request
	body: Record<string, unknown>
	now?: Date
}) {
	const { env, request } = input
	const now = input.now ?? new Date()
	const clearRecovery = await destroyAccountRecoveryCookie(
		env.COOKIE_SECRET,
		isSecureRequest(request),
	)
	const headers = { 'Set-Cookie': clearRecovery }
	if (input.body.startNewAccount !== true) {
		return authOperationResult(
			{ ok: true as const, redirectTo: routes.login.href() },
			{ headers },
		)
	}
	const recovery = await readRecoveryForAction({ ...input, now })
	if (!recovery) {
		return authOperationResult(recoveryExpired, { status: 401, headers })
	}
	if (recovery.session.proof === 'provider') {
		const releasable = await findSoftDeletedAccountById(
			env.APP_DB,
			recovery.account.id,
		)
		if (releasable) {
			await releaseSoftDeletedAccounts(env.APP_DB, [releasable], now)
		}
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'account_recovery_declined',
			result: 'success',
			email: recovery.account.email,
			ip: getRequestIp(request) ?? undefined,
			path: new URL(request.url).pathname,
			reason: 'released_for_new_account',
		})
	}
	return authOperationResult(
		{ ok: true as const, redirectTo: routes.signup.href() },
		{ headers },
	)
}
