import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	getAuthSessionExpiresAtMs,
	isSecureRequest,
	readParsedAuthSession,
	restoreAuthCookie,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import {
	desktopAuthHash,
	desktopAuthSecret,
} from '#app/desktop-auth-request.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'

const secretPattern = /^[A-Za-z0-9_-]{43}$/

export async function desktopPackageAppSession(
	request: Request,
	env: Env,
	data: {
		kind?: unknown
		challenge?: unknown
		accountId?: unknown
		code?: unknown
		verifier?: unknown
	},
	headers: Record<string, string>,
) {
	const reject = () => new Response(null, { status: 400, headers })
	const now = Date.now()
	setAuthSessionSecret(env.COOKIE_SECRET)
	if (data.kind === 'package-app-grant') {
		if (
			typeof data.challenge !== 'string' ||
			!secretPattern.test(data.challenge)
		)
			return reject()
		const parsed = await readParsedAuthSession(request, now)
		if (!parsed?.issuedAt || !parsed.sessionId || parsed.desktopPackageApp)
			return reject()
		if (data.accountId !== parsed.session.stableUserId) return reject()
		const expiry = getAuthSessionExpiresAtMs({
			issuedAt: parsed.issuedAt,
			rememberMe: parsed.session.rememberMe,
		})
		if (expiry <= now) return reject()
		const user = await readAuthenticatedAppUser(request, env)
		if (user?.sessionUserId !== parsed.session.stableUserId) return reject()
		const code = desktopAuthSecret()
		await env.APP_DB.batch([
			env.APP_DB.prepare(
				'DELETE FROM desktop_package_app_grants WHERE expires_at < ?',
			).bind(now),
			env.APP_DB.prepare(
				`INSERT INTO desktop_package_app_grants
				 (code_hash, challenge, person_id, source_session_id, source_activation_id, source_issued_at, source_remember_me, expires_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			).bind(
				await desktopAuthHash(code),
				data.challenge,
				user.sessionUserId,
				parsed.sessionId,
				parsed.activationId ?? parsed.sessionId,
				parsed.issuedAt,
				parsed.session.rememberMe ? 1 : 0,
				Math.min(now + 60_000, expiry),
			),
		])
		return Response.json({ code }, { headers })
	}
	if (
		typeof data.code !== 'string' ||
		!secretPattern.test(data.code) ||
		typeof data.verifier !== 'string' ||
		!secretPattern.test(data.verifier)
	)
		return reject()
	// Consume only while both the sign-in and the issuing visit are live.
	// Older grants have no visit ID, so any record for the sign-in blocks them.
	const grant = await env.APP_DB.prepare(
		`DELETE FROM desktop_package_app_grants
		 WHERE code_hash = ? AND challenge = ? AND expires_at > ?
		 AND NOT EXISTS (
		   SELECT 1 FROM revoked_auth_sessions
		   WHERE person_id = desktop_package_app_grants.person_id
		   AND session_id IN (source_session_id, 'activation:' || COALESCE(source_activation_id, source_session_id))
		   AND (requires_visit_check = 0 OR source_activation_id IS NULL)
		 )
		 RETURNING person_id, source_session_id, source_activation_id, source_issued_at, source_remember_me`,
	)
		.bind(
			await desktopAuthHash(data.code),
			await desktopAuthHash(data.verifier),
			now,
		)
		.first<{
			person_id: string
			source_session_id: string
			source_activation_id: string | null
			source_issued_at: number
			source_remember_me: number
		}>()
	if (!grant) return reject()
	const user = await env.APP_DB.prepare(
		'SELECT email, password_changed_at FROM users WHERE stable_user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL AND suspended_at IS NULL',
	)
		.bind(grant.person_id)
		.first<{ email: string; password_changed_at: string | null }>()
	if (
		!user ||
		isCredentialInvalidatedByStoredPasswordChange({
			issuedAtMs: grant.source_issued_at,
			storedPasswordChangedAt: user.password_changed_at,
		})
	)
		return reject()
	const source = {
		stableUserId: grant.person_id,
		email: user.email,
		rememberMe: grant.source_remember_me === 1,
		issuedAt: grant.source_issued_at,
		sid: grant.source_session_id,
		desktopPackageApp: true as const,
	}
	const restoreAt = Date.now()
	if (getAuthSessionExpiresAtMs(source) - restoreAt < 1000) return reject()
	const cookie = await restoreAuthCookie(
		source,
		isSecureRequest(request),
		restoreAt,
		grant.source_activation_id ?? grant.source_session_id,
	)
	return new Response(null, {
		status: 204,
		headers: { ...headers, 'Set-Cookie': cookie },
	})
}
