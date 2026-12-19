import {
	authenticateApiToken,
	getApiTokenIssuedAtMs,
} from '#worker/api-tokens/service.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { mintDesktopLoginGrant } from './desktop-login-grant.ts'

export const desktopCliGrantPath = '/desktop/cli-grant'

/**
 * Exchanges an interactive CLI login token for a challenge-bound desktop grant.
 * Grant redemption and browser session issuance live in `desktopSessionHttp`.
 */
export async function handleDesktopCliGrant(request: Request, env: Env) {
	const headers = { 'Cache-Control': 'private, no-store' }
	if (request.method !== 'POST')
		return new Response(null, { status: 405, headers })
	if (
		request.headers.get('Content-Type')?.split(';')[0]?.trim() !==
			'application/json' ||
		request.headers.has('Origin')
	)
		return new Response(null, { status: 400, headers })
	const parsed = await request.json().then(
		(data) => ({ ok: true as const, data }),
		() => ({ ok: false as const }),
	)
	const body = parsed.ok ? parsed.data : undefined
	const challenge =
		body && typeof body === 'object' && 'challenge' in body
			? body.challenge
			: undefined
	if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
		return new Response(null, { status: 400, headers })
	const audit = (result: 'success' | 'failure', email?: string) =>
		logAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'desktop_cli_grant',
			result,
			email,
			ip: getRequestIp(request) ?? undefined,
			path: desktopCliGrantPath,
		})
	const deny = async () => {
		await audit('failure')
		return Response.json(
			{ error: 'Sign in interactively with the Kody CLI, then try again.' },
			{ status: 401, headers },
		)
	}
	const token = /^Bearer (\S+)$/i.exec(
		request.headers.get('Authorization') ?? '',
	)?.[1]
	if (!token) return deny()
	return runOnD1Primary(async () => {
		const now = Date.now()
		const auth = await authenticateApiToken({
			db: env.APP_DB,
			token,
			now: new Date(now),
		})
		if (
			!auth.ok ||
			auth.record.created_via !== 'cli-login' ||
			auth.record.org_binding !== 'user' ||
			auth.record.profile_id !== null ||
			auth.record.rotated_at
		)
			return deny()
		const personId = auth.record.user_id
		const issuedAt = getApiTokenIssuedAtMs(auth.record)
		const user = await env.APP_DB.prepare(
			'SELECT email, password_changed_at FROM users WHERE stable_user_id = ? AND email_verified_at IS NOT NULL AND deleted_at IS NULL AND deleting_at IS NULL AND suspended_at IS NULL',
		)
			.bind(personId)
			.first<{ email: string; password_changed_at: string | null }>()
		if (
			!user ||
			isCredentialInvalidatedByStoredPasswordChange({
				issuedAtMs: issuedAt,
				storedPasswordChangedAt: user.password_changed_at,
			})
		)
			return deny()
		const code = await mintDesktopLoginGrant({
			db: env.APP_DB,
			challenge,
			personId,
			issuedAt,
			sessionExpiresAt: Date.parse(auth.record.expires_at),
			rememberMe: false,
			sourceTokenId: auth.record.id,
			now,
		})
		await audit('success', user.email)
		return Response.json({ code }, { headers })
	})
}
