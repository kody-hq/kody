/**
 * Server-side sign-out for the stateless `kody_session` cookie. Sign-out
 * records the cookie's session id here; `resolveRequestAuth` refuses any copy
 * of it. A row only needs to outlive the longest cookie lifetime: every cookie
 * of that session was issued before sign-out, and a revoked cookie can no
 * longer renew.
 */
import {
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
} from '#app/auth-session.ts'

const revokedAuthSessionLookupSql =
	'SELECT 1 AS revoked FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ? LIMIT 1'

export function prepareRevokedAuthSessionLookup(
	db: D1Database,
	input: { personId: string; sessionId: string },
) {
	return db
		.prepare(revokedAuthSessionLookupSql)
		.bind(input.personId, input.sessionId)
}

export async function revokeAuthSessions(
	db: D1Database,
	sessions: ReadonlyArray<{ personId: string; sessionId: string }>,
	now = Date.now(),
) {
	if (!sessions.length) return
	await db.batch([
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(now),
		...sessions.map((session) =>
			db
				.prepare(
					'INSERT OR REPLACE INTO revoked_auth_sessions (person_id, session_id, expires_at) VALUES (?, ?, ?)',
				)
				.bind(
					session.personId,
					session.sessionId,
					now + rememberedSessionMaxAgeMs,
				),
		),
	])
}

/** Revoke the request's `kody_session`, if it carries a valid signed one. */
export async function revokeRequestAuthSession(request: Request, env: Env) {
	const parsed = await readParsedAuthSession(request)
	if (!parsed?.sessionId) return
	await revokeAuthSessions(env.APP_DB, [
		{ personId: parsed.session.stableUserId, sessionId: parsed.sessionId },
	])
}
