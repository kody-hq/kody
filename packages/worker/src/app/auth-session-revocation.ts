/**
 * Server-side sign-out for the stateless `kody_session` cookie. Sign-out
 * records the cookie's session id here; `resolveRequestAuth` refuses any copy
 * of it. A row only needs to outlive the longest cookie lifetime: every cookie
 * of that session was issued before sign-out, and a revoked cookie can no
 * longer renew.
 */
import {
	createAuthCookie,
	destroyAuthCookie,
	isSecureRequest,
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'

const revokedAuthSessionLookupSql =
	'SELECT 1 AS revoked FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ? LIMIT 1'
export const browserAccountChangedMessage =
	'Your browser account changed. Reload and try again.'

// An account in the picker must still be able to sign back in. Revoke only
// the active visit on switch, keeping the family id available until sign-out.
function activationKey(id: string) {
	return `activation:${id}`
}

export function prepareRevokedAuthSessionLookup(
	db: D1Database,
	input: { personId: string; sessionId: string; activationId?: string },
) {
	if (input.activationId) {
		return db
			.prepare(
				'SELECT 1 AS revoked FROM revoked_auth_sessions WHERE person_id = ? AND session_id IN (?, ?) LIMIT 1',
			)
			.bind(input.personId, input.sessionId, activationKey(input.activationId))
	}
	return db
		.prepare(revokedAuthSessionLookupSql)
		.bind(input.personId, input.sessionId)
}

/** Sign-out must be visible even before the local replica catches up. */
export async function isAuthSessionRevoked(
	db: D1Database,
	key: { personId: string; sessionId: string; activationId?: string },
) {
	return Boolean(
		await runOnD1Primary(() =>
			prepareRevokedAuthSessionLookup(db, key).first(),
		),
	)
}

/**
 * Only the first switch from an activation may publish replacement cookies.
 * Two tabs can both pass the actor check before either response reaches the
 * browser. Claiming the unique revocation row orders them on the primary.
 */
export async function endBrowserAccountActivation(
	request: Request,
	env: Env,
): Promise<'absent' | 'ended' | 'stale'> {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const parsed = await readParsedAuthSession(request)
	if (!parsed?.sessionId) return 'absent'
	const now = Date.now()
	const db = env.APP_DB
	const [, claim] = await db.batch([
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(now),
		db
			.prepare(
				`INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at)
			 VALUES (?, ?, ?) ON CONFLICT (person_id, session_id) DO NOTHING`,
			)
			.bind(
				parsed.session.stableUserId,
				activationKey(parsed.activationId ?? parsed.sessionId),
				now + rememberedSessionMaxAgeMs,
			),
	])
	return claim!.meta.changes === 1 ? 'ended' : 'stale'
}

/** The old cookie will be gone by the time the new account completes verification. */
export async function clearBrowserSessionForLogin(request: Request, env: Env) {
	if ((await endBrowserAccountActivation(request, env)) === 'stale') return null
	return destroyAuthCookie(isSecureRequest(request))
}

/** A fresh sign-in replaces a visit. A remember-me renewal keeps it. */
export async function replaceBrowserSession(
	request: Request,
	env: Env,
	session: AuthSession,
	issuedAt?: number,
) {
	if ((await endBrowserAccountActivation(request, env)) === 'stale') return null
	return createAuthCookie(session, isSecureRequest(request), issuedAt)
}

export async function revokeAuthSessions(
	db: D1Database,
	sessions: ReadonlyArray<{ personId: string; sessionId: string }>,
) {
	if (sessions.length === 0) return
	const now = Date.now()
	await db.batch([
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(now),
		...sessions.map(({ personId, sessionId }) =>
			db
				.prepare(
					'INSERT OR REPLACE INTO revoked_auth_sessions (person_id, session_id, expires_at) VALUES (?, ?, ?)',
				)
				.bind(personId, sessionId, now + rememberedSessionMaxAgeMs),
		),
	])
}

/** Revoke the request's `kody_session`, if it carries a valid signed one. */
export async function revokeRequestAuthSession(request: Request, env: Env) {
	const parsed = await readParsedAuthSession(request)
	if (!parsed?.sessionId) return
	await revokeAuthSessions(env.APP_DB, [
		{
			personId: parsed.session.stableUserId,
			sessionId: parsed.sessionId,
		},
	])
}
