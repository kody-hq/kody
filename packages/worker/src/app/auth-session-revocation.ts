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
import {
	advancePickerClaim,
	readAccountChangeAttempt,
	readPickerClaim,
	writeAccountChangeAttempt,
	writeAccountSwitchMarker,
	writeVisitAccounts,
	type BackgroundAccount,
} from '#app/account-switch-cookies.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { prepareAccountDeviceApproval } from '#worker/oauth-device/store.ts'

// Older Workers only check the family ID. They must refuse a family with
// ended visits. Here the activation record tells us which visit ended.
const revokedAuthSessionLookupSql =
	'SELECT 1 AS revoked FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ? AND requires_visit_check = 0 LIMIT 1'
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
				 FROM revoked_auth_sessions WHERE person_id = ? AND session_id IN (?, ?) AND requires_visit_check = 0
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
	const picker =
		!parsed?.sessionId && includePicker
			? await readPickerClaim(request, env.COOKIE_SECRET)
			: null
	let personId: string
	let source: string
	if (parsed?.sessionId) {
		personId = parsed.session.stableUserId
		source = activationKey(parsed.activationId ?? parsed.sessionId)
	} else if (picker) {
		personId = picker.personId
		source = 'picker:' + picker.id
	} else return null
	const attempt = await readAccountChangeAttempt(
		request,
		env.COOKIE_SECRET,
		source,
	)
	return {
		personId,
		sessionId: parsed?.sessionId,
		source,
		attempt,
		picker,
		generation: parsed?.generation ?? 0,
		retryRoot: parsed?.retryRoot ?? source,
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
		replacement?: {
			personId: string
			activationId: string
			sessionId: string
			deviceId?: string
		}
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
				   SELECT retry_count, replacement_person_id, replacement_activation_id, replacement_session_id
				   FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ?
				 ), entries(person_id, session_id, replacement_person_id, replacement_activation_id, replacement_session_id, retry_count, requires_visit_check) AS (
				   VALUES (?, ?, ?, ?, ?, ?, 0),
				          (?, ?, NULL, NULL, NULL, 0, 1)${entries.map(() => ', (?, ?, NULL, NULL, NULL, 0, 0)').join('')}
				   UNION ALL
				   SELECT replacement_person_id, 'activation:' || replacement_activation_id, NULL, NULL, NULL, 0, 0
				   FROM prior WHERE replacement_activation_id IS NOT NULL
				   UNION ALL
				   SELECT replacement_person_id, replacement_session_id, NULL, NULL, NULL, 0, 1
				   FROM prior WHERE replacement_session_id IS NOT NULL
				 )
				 INSERT INTO revoked_auth_sessions
				   (person_id, session_id, replacement_person_id, replacement_activation_id, replacement_session_id, retry_count, requires_visit_check, expires_at)
				 SELECT *, ? FROM entries
				 WHERE session_id IS NOT NULL AND COALESCE((SELECT retry_count FROM prior), -1) = ?
				 AND NOT EXISTS (
				   SELECT 1 FROM prior p JOIN revoked_auth_sessions r
				   ON r.person_id = p.replacement_person_id
				   AND r.session_id = 'activation:' || p.replacement_activation_id
				 )${device ? ' AND ' + device.condition : ''}
				 ON CONFLICT(person_id, session_id) DO UPDATE SET
				   replacement_person_id = excluded.replacement_person_id,
				   replacement_activation_id = excluded.replacement_activation_id,
				   replacement_session_id = excluded.replacement_session_id,
				   retry_count = excluded.retry_count,
				   expires_at = MAX(revoked_auth_sessions.expires_at, excluded.expires_at),
				   requires_visit_check = excluded.requires_visit_check
				 -- A compatibility record must never weaken an existing full sign-out.
				 WHERE excluded.requires_visit_check = 0 OR revoked_auth_sessions.requires_visit_check = 1`,
			)
			.bind(
				key.personId,
				key.source,
				key.personId,
				key.source,
				options.replacement?.personId ?? null,
				options.replacement?.activationId ?? null,
				options.replacement?.sessionId ?? null,
				key.attempt,
				key.personId,
				key.sessionId ?? null,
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
		// Order saved lists by when the change started, before the database
		// write. A delayed response can finish after a successful retry.
		savedAt: now,
		generation: key.generation + key.attempt,
		isRetry: key.attempt > 0,
		retryRoot: key.retryRoot,
		picker: key.picker,
	}
}

/** The old cookie will be gone by the time the new account completes verification. */
export async function clearBrowserSessionForLogin(request: Request, env: Env) {
	return publishBrowserSession(request, env, null)
}

type BrowserSignInOptions = {
	issuedAt?: number
	deviceId?: string
	savedAccounts?: ReadonlyArray<BackgroundAccount>
}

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
						sessionId,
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
				previous,
			),
		)
	if (previous.status === 'ended' && previous.picker)
		cookies.push(
			await advancePickerClaim(request, env.COOKIE_SECRET, previous.picker),
		)
	if (sessionId && !previous.picker)
		cookies.push(
			...(await writeVisitAccounts(
				request,
				env.COOKIE_SECRET,
				previous,
				sessionId,
				options.savedAccounts,
			)),
		)
	if (previous.status === 'ended')
		cookies.push(
			await writeAccountSwitchMarker(request, env.COOKIE_SECRET, sessionId),
		)
	return cookies
}

/** Full sign-out includes the browser's signed families and any replacement
 * that committed before its cookie reached the browser. */
export async function revokeAllBrowserSessions(
	request: Request,
	env: Env,
	sessions: ReadonlyArray<{ personId: string; sessionId: string }>,
) {
	const source = await accountChangeSource(request, env, true)
	const unique = new Map(
		sessions.map((entry) => [entry.personId + ':' + entry.sessionId, entry]),
	)
	await revokeAuthSessions(env.APP_DB, [...unique.values()], source)
}

function prepareBrowserSignOut(
	db: D1Database,
	{ personId, source }: { personId: string; source: string },
	expiresAt: number,
) {
	return [
		// A sign-in may have committed without delivering its cookie yet.
		db
			.prepare(
				`INSERT OR REPLACE INTO revoked_auth_sessions (person_id, session_id, expires_at)
				 SELECT replacement_person_id, replacement_session_id, ?
				 FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ?
				   AND replacement_person_id IS NOT NULL AND replacement_session_id IS NOT NULL`,
			)
			.bind(expiresAt, personId, source),
		// Reserve an unused visit or picker. For an existing claim, invalidate
		// retries already offered to other tabs before forgetting the replacement.
		db
			.prepare(
				`INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at) VALUES (?, ?, ?)
				 ON CONFLICT(person_id, session_id) DO UPDATE SET
				   retry_count = revoked_auth_sessions.retry_count + 1,
				   replacement_person_id = NULL, replacement_session_id = NULL, replacement_activation_id = NULL,
				   expires_at = MAX(revoked_auth_sessions.expires_at, excluded.expires_at)`,
			)
			.bind(personId, source, expiresAt),
	]
}

export async function revokeAuthSessions(
	db: D1Database,
	sessions: ReadonlyArray<{ personId: string; sessionId: string }>,
	source?: { personId: string; source: string } | null,
) {
	if (!sessions.length && !source) return
	const now = Date.now()
	const expiresAt = now + rememberedSessionMaxAgeMs
	await db.batch([
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(now),
		...(source ? prepareBrowserSignOut(db, source, expiresAt) : []),
		...sessions.map(({ personId, sessionId }) =>
			db
				.prepare(
					'INSERT OR REPLACE INTO revoked_auth_sessions (person_id, session_id, expires_at) VALUES (?, ?, ?)',
				)
				.bind(personId, sessionId, expiresAt),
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
