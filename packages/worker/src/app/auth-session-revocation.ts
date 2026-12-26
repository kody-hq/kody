/**
 * Server-side sign-out for the stateless `kody_session` cookie. Sign-out
 * records the cookie's session id here; `resolveRequestAuth` refuses any copy
 * of it. A row only needs to outlive the longest cookie lifetime: every cookie
 * of that session was issued before sign-out, and a revoked cookie can no
 * longer renew.
 */
import {
	clearPreviousAuthCookies,
	createAuthCookie,
	createAuthSessionId,
	isSecureRequest,
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	readAccountChangeAttempt,
	readAccountPicker,
	writeBackgroundAccounts,
	type BackgroundAccount,
	writeAccountChangeAttempt,
	writeAccountSwitchMarker,
} from '#app/account-switch-cookies.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { prepareAccountDeviceApproval } from '#worker/oauth-device/store.ts'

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
	let saved: Array<BackgroundAccount> | undefined
	if (parsed?.sessionId) {
		personId = parsed.session.stableUserId
		source = activationKey(parsed.activationId ?? parsed.sessionId)
	} else {
		if (!includePicker) return null
		// Two tabs using the same picker compete for one transition. A new
		// picker may contain exactly the same accounts after a later expiry.
		const picker = await readAccountPicker(request, env.COOKIE_SECRET)
		if (!picker?.accounts[0]) return null
		saved = picker.accounts
		personId = picker.accounts[0].stableUserId
		source =
			'picker:' + (picker.id ?? (await sha256Base64Url(JSON.stringify(saved))))
	}
	const attempt = await readAccountChangeAttempt(
		request,
		env.COOKIE_SECRET,
		source,
	)
	return {
		personId,
		source,
		attempt,
		saved,
		generation: parsed?.generation ?? 0,
	}
}

/** Offer another attempt only when signing in without a live account. */
export async function retryInterruptedAccountChange(
	request: Request,
	env: Env,
) {
	const key = await accountChangeSource(request, env, true)
	if (!key) return
	const previous = await runOnD1Primary(() =>
		env.APP_DB.prepare(
			'SELECT retry_count FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ?',
		)
			.bind(key.personId, key.source)
			.first<{ retry_count: number }>(),
	)
	if (!previous || key.attempt === previous.retry_count + 1) return
	return writeAccountChangeAttempt(
		request,
		env.COOKIE_SECRET,
		key.source,
		previous.retry_count + 1,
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
		replacement?: { personId: string; activationId: string; deviceId?: string }
		signOut?: ReadonlyArray<{ personId: string; sessionId: string }>
	} = {},
) {
	const key = await accountChangeSource(
		request,
		env,
		options.includePicker === true,
	)
	const db = env.APP_DB
	const device =
		options.replacement?.deviceId !== undefined
			? prepareAccountDeviceApproval(
					db,
					options.replacement.deviceId,
					options.replacement.personId,
					key !== null,
				)
			: null
	if (!key) {
		// With no visit or picker to replace, consuming the approval is the
		// only write. A concurrent completion cannot issue a second session.
		if (device && !(await device.consume.run()).meta.changes)
			return { status: 'stale' as const, generation: 0 }
		return { status: 'absent' as const, generation: 0 }
	}
	const entries = options.signOut ?? []
	const now = Date.now()
	// The first claim requires an absent row. A retry requires the exact
	// revision shown on its sign-in page. Retire the previous response's
	// activation and store the new one under that same condition.
	const [, claim, approval] = await db.batch([
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(now),
		db
			.prepare(
				`WITH prior AS MATERIALIZED (
				   SELECT retry_count, replacement_person_id, replacement_activation_id
				   FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ?
				 ), entries(person_id, session_id, replacement_person_id, replacement_activation_id, retry_count) AS (
				   VALUES (?, ?, ?, ?, ?)${entries.map(() => ', (?, ?, NULL, NULL, 0)').join('')}
				   UNION ALL
				   SELECT replacement_person_id, 'activation:' || replacement_activation_id, NULL, NULL, 0
				   FROM prior WHERE replacement_activation_id IS NOT NULL
				 )
				 INSERT OR REPLACE INTO revoked_auth_sessions
				   (person_id, session_id, replacement_person_id, replacement_activation_id, retry_count, expires_at)
				 SELECT *, ? FROM entries
				 WHERE COALESCE((SELECT retry_count FROM prior), -1) = ?
				 AND NOT EXISTS (
				   SELECT 1 FROM prior p JOIN revoked_auth_sessions r
				   ON r.person_id = p.replacement_person_id
				   AND r.session_id = 'activation:' || p.replacement_activation_id
				 )${device ? ' AND ' + device.condition : ''}`,
			)
			.bind(
				key.personId,
				key.source,
				key.personId,
				key.source,
				options.replacement?.personId ?? null,
				options.replacement?.activationId ?? null,
				key.attempt,
				...entries.flatMap(({ personId, sessionId }) => [personId, sessionId]),
				now + rememberedSessionMaxAgeMs,
				key.attempt - 1,
				...(device?.bindings ?? []),
			),
		...(device ? [device.consume] : []),
	])
	const changed =
		claim!.meta.changes > 0 && (!device || approval!.meta.changes === 1)
	return {
		status: changed ? ('ended' as const) : ('stale' as const),
		generation: key.generation + key.attempt,
		saved: key.saved,
	}
}

/** The old cookie will be gone by the time the new account completes verification. */
export async function clearBrowserSessionForLogin(request: Request, env: Env) {
	return publishBrowserSession(request, env, null)
}

type BrowserSignInOptions = { issuedAt?: number; deviceId?: string }

/** A fresh sign-in replaces a visit. A remember-me renewal keeps it. */
export async function replaceBrowserSession(
	request: Request,
	env: Env,
	session: AuthSession,
	options?: BrowserSignInOptions,
) {
	return publishBrowserSession(request, env, session, options)
}

/** A plain form or a provider redirect has no client handler to alert other tabs. */
async function publishBrowserSession(
	request: Request,
	env: Env,
	session: AuthSession | null,
	options: BrowserSignInOptions = {},
) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const secure = isSecureRequest(request)
	const sessionId = session ? createAuthSessionId() : null
	const previous = await endBrowserAccountActivation(request, env, {
		includePicker: session !== null,
		replacement:
			session && sessionId
				? {
						personId: session.stableUserId,
						activationId: sessionId,
						deviceId: options.deviceId,
					}
				: undefined,
	})
	if (previous.status === 'stale') return null
	const cookies = await clearPreviousAuthCookies(
		request,
		session ? previous.generation : undefined,
	)
	if (session && sessionId)
		cookies.unshift(
			await createAuthCookie(
				session,
				secure,
				options.issuedAt,
				sessionId,
				undefined,
				previous.generation,
			),
		)
	// Selection and sign-out already rewrite the list. A credential sign-in
	// must also retire its picker ID without extending any saved sign-in.
	if (previous.status === 'ended' && previous.saved)
		cookies.push(
			await writeBackgroundAccounts(request, env.COOKIE_SECRET, previous.saved),
		)
	if (previous.status === 'ended')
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
