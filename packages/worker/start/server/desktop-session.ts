import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { desktopAuthHash } from '#app/desktop-auth-request.ts'
import { getStartRequestEnv } from './request-env.ts'
import { setAuthSessionSecret } from '#app/auth-session.ts'
import {
	BrowserAccountAddError,
	issueBrowserSession,
	browserAccountAddState,
} from '#app/browser-account-switch.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { desktopPackageAppSession } from './desktop-package-app-session.ts'

export async function desktopSessionHttp({ request }: { request: Request }) {
	const env = getStartRequestEnv()
	const headers = { 'Cache-Control': 'private, no-store' }
	const reject = () =>
		Response.json(
			{ error: 'Desktop sign-in expired. Please try again.' },
			{ status: 400, headers },
		)
	if (
		request.headers.get('Content-Type')?.split(';')[0]?.trim() !==
			'application/json' ||
		(request.headers.has('Origin') &&
			request.headers.get('Origin') !== new URL(request.url).origin)
	)
		return reject()
	let data: {
		code?: unknown
		verifier?: unknown
		adding?: unknown
		kind?: unknown
		challenge?: unknown
		accountId?: unknown
	}
	try {
		data = await request.json()
	} catch {
		return reject()
	}
	if (
		data?.kind === 'package-app-grant' ||
		data?.kind === 'package-app-session'
	)
		return desktopPackageAppSession(request, env, data, headers)
	if (
		typeof data?.code !== 'string' ||
		!/^[A-Za-z0-9_-]{43}$/.test(data.code) ||
		typeof data.verifier !== 'string' ||
		!/^[A-Za-z0-9_-]{43}$/.test(data.verifier)
	)
		return reject()
	const now = Date.now()
	if (
		data.adding === true &&
		(await browserAccountAddState(request, env)) !== 'valid'
	)
		return reject()
	const grant = await env.APP_DB.prepare(
		`DELETE FROM desktop_login_grants
		WHERE code_hash = ? AND challenge = ? AND expires_at >= ?
		AND (source_token_id IS NULL OR EXISTS (
			SELECT 1 FROM api_tokens
			WHERE id = desktop_login_grants.source_token_id
			AND user_id = desktop_login_grants.person_id
			AND created_via = 'cli-login' AND revoked_at IS NULL
			AND rotated_at IS NULL AND deleted_at IS NULL AND expires_at > ?
		))
		RETURNING *`,
	)
		.bind(
			await desktopAuthHash(data.code),
			await desktopAuthHash(data.verifier),
			now,
			new Date(now).toISOString(),
		)
		.first<{
			person_id: string
			session_issued_at: number
			session_expires_at: number
			remember_me: number
		}>()
	if (!grant || grant.session_expires_at < now) return reject()
	const user = await env.APP_DB.prepare(
		'SELECT email, password_changed_at FROM users WHERE stable_user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL AND suspended_at IS NULL',
	)
		.bind(grant.person_id)
		.first<{ email: string; password_changed_at: string | null }>()
	if (
		!user ||
		isCredentialInvalidatedByStoredPasswordChange({
			issuedAtMs: grant.session_issued_at,
			storedPasswordChangedAt: user.password_changed_at,
		})
	)
		return reject()
	setAuthSessionSecret(env.COOKIE_SECRET)
	let cookies: Array<string>
	try {
		cookies = await issueBrowserSession(
			request,
			env,
			{
				stableUserId: grant.person_id,
				email: user.email,
				rememberMe: grant.remember_me === 1,
			},
			{ issuedAt: now },
		)
	} catch (error) {
		if (error instanceof BrowserAccountAddError) return reject()
		throw error
	}
	await logAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'auth',
		action: 'login',
		result: 'success',
		email: user.email,
		ip: getRequestIp(request) ?? undefined,
		path: '/desktop/session',
	})
	const response = new Response(null, {
		status: 204,
		headers,
	})
	for (const cookie of cookies) response.headers.append('Set-Cookie', cookie)
	return response
}
