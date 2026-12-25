/**
 * Server-side sign-out for the stateless `kody_session` cookie. Sign-out
 * records the cookie's session id here; `resolveRequestAuth` refuses any copy
 * of it. A row only needs to outlive the longest cookie lifetime: every cookie
 * of that session was issued before sign-out, and a revoked cookie can no
 * longer renew.
 */
import {
	createAuthCookie,
	createAuthSessionId,
	destroyAuthCookie,
	isSecureRequest,
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	readAccountChangeAttempt,
	readBackgroundAccounts,
	writeAccountChangeAttempt,
	writeAccountSwitchMarker,
} from '#app/account-switch-cookies.ts'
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
				`SELECT 1 AS revoked, session_id LIKE 'activation:%' AS activation
				 FROM revoked_auth_sessions WHERE person_id = ? AND session_id IN (?, ?)
				 ORDER BY activation DESC LIMIT 1`,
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

async function accountChangeSource(
	request: Request,
	env: Env,
	includePicker: boolean,
) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const parsed = await readParsedAuthSession(request)
	let personId: string
	let source: string
	if (parsed?.sessionId) {
		personId = parsed.session.stableUserId
		source = activationKey(parsed.activationId ?? parsed.sessionId)
	} else {
		if (!includePicker) return null
		// A signed-out browser can still choose between saved accounts. Both
		// tabs carry the same signed list, regardless of which row they choose.
		const saved = await readBackgroundAccounts(request, env.COOKIE_SECRET)
		if (!saved[0]) return null
		personId = saved[0].stableUserId
		source = 'picker:' + (await sha256Base64Url(JSON.stringify(saved)))
	}
	const sessionId = await readAccountChangeAttempt(
		request,
		env.COOKIE_SECRET,
		source,
	)
	return { personId, source, sessionId }
}

/** Called only when displaying the sign-in page without a live account. */
export async function retryInterruptedAccountChange(
	request: Request,
	env: Env,
) {
	const key = await accountChangeSource(request, env, true)
	if (!key || !(await isAuthSessionRevoked(env.APP_DB, key))) return
	return writeAccountChangeAttempt(
		request,
		env.COOKIE_SECRET,
		key.source,
		key.sessionId,
	)
}

/**
 * Only one transition may publish replacement cookies. A sign-out must also
 * revoke the requested sign-ins in the very same write, or remain retryable.
 */
export async function endBrowserAccountActivation(
	request: Request,
	env: Env,
	options: {
		includePicker?: boolean
		signOut?: ReadonlyArray<{ personId: string; sessionId: string }>
	} = {},
): Promise<'absent' | 'ended' | 'stale'> {
	const key = await accountChangeSource(
		request,
		env,
		options.includePicker === true,
	)
	if (!key) return 'absent'
	const entries = [key, ...(options.signOut ?? [])]
	const now = Date.now()
	const db = env.APP_DB
	const [, claim] = await db.batch([
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(now),
		db
			.prepare(
				`WITH entries(person_id, session_id) AS (VALUES ${entries.map(() => '(?, ?)').join(', ')})
				 INSERT OR REPLACE INTO revoked_auth_sessions (person_id, session_id, expires_at)
				 SELECT person_id, session_id, ? FROM entries
				 WHERE NOT EXISTS (SELECT 1 FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ?)`,
			)
			.bind(
				...entries.flatMap(({ personId, sessionId }) => [personId, sessionId]),
				now + rememberedSessionMaxAgeMs,
				key.personId,
				key.sessionId,
			),
	])
	return claim!.meta.changes > 0 ? 'ended' : 'stale'
}

/** The old cookie will be gone by the time the new account completes verification. */
export async function clearBrowserSessionForLogin(request: Request, env: Env) {
	return publishBrowserSession(request, env, null)
}

/** A fresh sign-in replaces a visit. A remember-me renewal keeps it. */
export async function replaceBrowserSession(
	request: Request,
	env: Env,
	session: AuthSession,
	issuedAt?: number,
) {
	return publishBrowserSession(request, env, session, issuedAt)
}

/** A plain form or a provider redirect has no client handler to alert other tabs. */
async function publishBrowserSession(
	request: Request,
	env: Env,
	session: AuthSession | null,
	issuedAt?: number,
) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const secure = isSecureRequest(request)
	const sessionId = session ? createAuthSessionId() : null
	const cookies = [
		session && sessionId
			? await createAuthCookie(session, secure, issuedAt, sessionId)
			: await destroyAuthCookie(secure),
	]
	const previous = await endBrowserAccountActivation(request, env)
	if (previous === 'stale') return null
	if (previous === 'ended')
		cookies.push(
			await writeAccountSwitchMarker(request, env.COOKIE_SECRET, sessionId),
		)
	return cookies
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
