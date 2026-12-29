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
	getAuthSessionExpiresAtMs,
	getAuthSessionId,
	isSecureRequest,
	readBrowserSignOutKeys,
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import {
	advancePickerClaim,
	readAccountChangeAttempt,
	readAccountsForSignOut,
	readPickerClaim,
	writeAccountChangeAttempt,
	writeAccountSwitchMarker,
	writeVisitAccounts,
	type BackgroundAccount,
} from '#app/account-switch-cookies.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import {
	isAccountDeviceBrowserRetired,
	prepareAccountDeviceApproval,
	prepareAccountDeviceSignOut,
	type AccountDeviceSignOut,
} from '#worker/oauth-device/store.ts'
import {
	clearAccountDeviceBrowsers,
	deviceBrowserLifetimeSeconds,
	deviceSignOutKey,
	readAccountDeviceBrowsers,
	readAccountDeviceCodeHash,
	readAccountDeviceEpoch,
	reserveAccountDeviceGroup,
	serializeDeviceCookie,
} from '#app/account-device-cookie.ts'
import { personalOrgMembershipSql } from '#worker/orgs/personal-org-sql.ts'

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

/** One primary read per delivery. Two sockets for the same person can
 * belong to different visits, so return the affected recipient IDs. */
export async function revokedVisitRecipients(
	db: D1Database,
	visits: ReadonlyArray<RevocationKey & { id: string; activationId: string }>,
) {
	const [first] = visits
	if (!first) return new Set<string>()
	if (visits.length === 1) {
		return new Set((await isAuthSessionRevoked(db, first)) ? [first.id] : [])
	}
	const keys = visits.map(({ id, personId, sessionId, activationId }) => ({
		id,
		personId,
		sessionId,
		activation: activationKey(activationId),
	}))
	const { results } = await runOnD1Primary(() =>
		db
			.prepare(
				`SELECT json_extract(v.value, '$.id') AS id
				 FROM json_each(?) v WHERE EXISTS (
					SELECT 1 FROM revoked_auth_sessions
					WHERE person_id = json_extract(v.value, '$.personId')
					  AND session_id IN (
						json_extract(v.value, '$.sessionId'), json_extract(v.value, '$.activation')
					  )
					  AND requires_visit_check = 0
				 )`,
			)
			.bind(JSON.stringify(keys))
			.all<{ id: string }>(),
	)
	return new Set(results.map(({ id }) => id))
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

/** Remember which visit or saved list requested the code, even if its
 * response arrives after the browser cleared that list. */
export async function deviceSignInSource(request: Request, env: Env) {
	const key = await accountChangeSource(request, env, true)
	if (!key) return {}
	// A lost sign-out response also leaves the old picker or visit behind.
	// Only a code requested after that sign-out can use its exact revision.
	const prior = await previousAccountChange(env, key)
	return {
		openingSource: key.source,
		afterSignOutAttempt:
			prior && !prior.replacement_activation_id
				? prior.retry_count + 1
				: undefined,
	}
}

function previousAccountChange(
	env: Env,
	key: { personId: string; source: string },
) {
	return runOnD1Primary(() =>
		env.APP_DB.prepare(
			'SELECT retry_count, replacement_activation_id FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ?',
		)
			.bind(key.personId, key.source)
			.first<{
				retry_count: number
				replacement_activation_id: string | null
			}>(),
	)
}

/** Offer another attempt only when signing in without a live account. */
export async function retryInterruptedAccountChange(
	request: Request,
	env: Env,
	method: 'credentials' | 'device' = 'credentials',
) {
	const key = await accountChangeSource(request, env, true)
	if (!key) return
	const previous = await previousAccountChange(env, key)
	if (!previous || key.attempt === previous.retry_count + 1) return
	// A code can recover a lost response, but cannot restart after sign-out.
	if (method === 'device' && !previous.replacement_activation_id) return
	return writeAccountChangeAttempt(
		request,
		env.COOKIE_SECRET,
		key.source,
		previous.retry_count + 1,
	)
}

type SavedAccountCheck = {
	passwordChangedAt: string | null
	expiresAt: number
	email: string
	username: string
}

type ReplacementVisit = {
	personId: string
	activationId: string
	sessionId: string
} & (
	| { savedAccount: SavedAccountCheck; device?: never }
	| {
			savedAccount?: never
			device?: { id: string; expiresAt: number; afterSignOutAttempt?: number }
	  }
)

// Match the exact password timestamp the picker validated, including NULL.
// Restoring the cookie also needs at least one full second of lifetime.
function savedAccountGuard(visit: ReplacementVisit) {
	const saved = visit.savedAccount
	if (!saved) return null
	return {
		condition: `EXISTS (
			SELECT 1 ${personalOrgMembershipSql}
			AND u.deleting_at IS NULL AND u.suspended_at IS NULL
			AND u.password_changed_at IS ? AND u.email = ? AND u.username IS ?
			AND ? >= unixepoch('subsec') * 1000 + 1000
			AND NOT EXISTS (${revokedAuthSessionLookupSql})
		)`,
		bindings: [
			visit.personId,
			saved.passwordChangedAt,
			saved.email,
			saved.username,
			saved.expiresAt,
			visit.personId,
			visit.sessionId,
		],
	}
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
		replacement?: ReplacementVisit
		signOut?: ReadonlyArray<{ personId: string; sessionId: string }>
	} = {},
) {
	const key = await accountChangeSource(
		request,
		env,
		options.includePicker === true,
	)
	const db = env.APP_DB
	const replacement = options.replacement
	const device = replacement?.device
		? prepareAccountDeviceApproval(
				db,
				replacement.device.id,
				replacement.personId,
				replacement.sessionId,
				key?.source ?? null,
				replacement.device.expiresAt,
			)
		: null
	// Order the visit and its saved list by the start of the same change.
	// A retry can finish before the first database call returns.
	const activatedAt = Date.now()
	if (!key) {
		if (replacement?.savedAccount)
			return { status: 'stale' as const, generation: 0 }
		if (device) {
			const [approval] = await db.batch([device.consume, device.link])
			if (!approval!.meta.changes)
				return { status: 'stale' as const, generation: 0 }
		}
		return { status: 'absent' as const, generation: 0, activatedAt }
	}
	const entries = options.signOut ?? []
	const afterSignOutAttempt = replacement?.device?.afterSignOutAttempt
	const attempt = Math.max(afterSignOutAttempt ?? 0, key.attempt)
	// A fresh code can use the sign-out it observed. A newer retry may
	// replace a pending sign-in, but must never pass a later sign-out.
	const requireReplacement = device && attempt !== afterSignOutAttempt
	// Recheck the destination in the same write that ends the opening visit.
	const guard = device ?? (replacement && savedAccountGuard(replacement))
	// The first claim requires an absent row. A retry requires the exact
	// revision shown on its sign-in page. Retire the previous response's
	// activation and store the new one under that same condition.
	const [, claim, approval] = await db.batch([
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(activatedAt),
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
				 )${guard ? ' AND ' + guard.condition : ''}
				 ${requireReplacement ? 'AND NOT EXISTS (SELECT 1 FROM prior WHERE replacement_activation_id IS NULL)' : ''}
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
				replacement?.personId ?? null,
				replacement?.activationId ?? null,
				replacement?.sessionId ?? null,
				attempt,
				key.personId,
				key.sessionId ?? null,
				...entries.flatMap(({ personId, sessionId }) => [personId, sessionId]),
				activatedAt + rememberedSessionMaxAgeMs,
				attempt - 1,
				...(guard?.bindings ?? []),
			),
		...(device ? [device.consume, device.link] : []),
	])
	const changed =
		claim!.meta.changes > 0 && (!device || approval!.meta.changes === 1)
	return {
		status: changed ? ('ended' as const) : ('stale' as const),
		activatedAt,
		savedAt: activatedAt,
		generation: key.generation + attempt,
		isRetry: attempt > 0,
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
	device?: { id: string; afterSignOutAttempt?: number }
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
	// A late database reply must not extend the cookie beyond its sign-out link.
	const issuedAt = options.issuedAt ?? (options.device ? Date.now() : undefined)
	const device =
		options.device && session
			? {
					...options.device,
					expiresAt: Math.ceil(
						getAuthSessionExpiresAtMs({
							issuedAt,
							rememberMe: session.rememberMe,
						}) / 1000,
					),
				}
			: undefined
	const previous = await endBrowserAccountActivation(request, env, {
		includePicker: session !== null,
		replacement:
			session && sessionId
				? {
						personId: session.stableUserId,
						activationId: sessionId,
						sessionId,
						device,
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
				issuedAt,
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

type RevocationKey = { personId: string; sessionId: string }

/** Before accepting a full sign-out, establish a group in the browser.
 * Any earlier device completion already sent its marker, so the next POST
 * will see it. New requests must use the group the POST will retire. */
export async function prepareBrowserSignOut(request: Request, env: Env) {
	const url = new URL(request.url)
	const epoch = await readAccountDeviceEpoch(request, env)
	const confirmed = url.searchParams.get('confirmSignOut')
	if (confirmed !== null) {
		const markers = await readAccountDeviceBrowsers(request, env)
		// Another tab can replace the shared cookie before the POST arrives.
		// Both groups will be included in the sign-out transaction.
		if (epoch && markers.some((marker) => marker.reservation === confirmed))
			return null
		throw new Error('Allow cookies and try signing out again.')
	}
	// Keep a previous group reachable even if its first device redirect
	// has yet to deliver the browser marker.
	const active =
		epoch &&
		!(await runOnD1Primary(() =>
			isAccountDeviceBrowserRetired(env.APP_DB, epoch.id),
		))
	const { reservation, cookies } = await reserveAccountDeviceGroup(
		request,
		env,
		active ? epoch.id : crypto.randomUUID(),
	)
	url.searchParams.set('confirmSignOut', reservation)
	const headers = new Headers({
		Location: url.search,
		'Cache-Control': 'private, no-store',
	})
	for (const cookie of cookies) headers.append('Set-Cookie', cookie)
	return new Response(null, { status: 307, headers })
}

/** Collect all signed sources, regardless of which account won the last
 * switch. A saved account or an older renewal can have its own pending reply. */
export async function revokeAllBrowserSessions(request: Request, env: Env) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const [signed, { accounts, claims }, browsers, deviceCodeHash, epoch] =
		await Promise.all([
			readBrowserSignOutKeys(request),
			readAccountsForSignOut(request, env.COOKIE_SECRET),
			readAccountDeviceBrowsers(request, env, { forSignOut: true }),
			readAccountDeviceCodeHash(request, env),
			readAccountDeviceEpoch(request, env),
		])
	const keys: Array<RevocationKey> = []
	function addVisit(
		personId: string,
		sessionId: string,
		activationId?: string,
	) {
		keys.push(
			{ personId, sessionId },
			{ personId, sessionId: activationKey(sessionId) },
		)
		if (activationId && activationId !== sessionId)
			keys.push({ personId, sessionId: activationKey(activationId) })
	}
	for (const visit of signed)
		addVisit(visit.personId, visit.sessionId, visit.activationId)
	for (const account of accounts)
		addVisit(
			account.stableUserId,
			getAuthSessionId(account.issuedAt, account.sid),
			account.activationId,
		)
	for (const { personId, id, listId } of claims) {
		keys.push({ personId, sessionId: 'picker:' + listId })
		if (id !== listId) keys.push({ personId, sessionId: 'picker:' + id })
	}
	// The first device redirect may not have delivered its marker yet.
	const browserIds = new Set(browsers.map((browser) => browser.id))
	if (epoch) browserIds.add(epoch.id)
	// Retire only this POST's reservation. Another tab may have sent its
	// own confirmation for the same group and still need to follow links.
	const confirmed = new URL(request.url).searchParams.get('confirmSignOut')
	if (confirmed && browsers.some((item) => item.reservation === confirmed))
		browserIds.add(deviceSignOutKey(confirmed))
	const device =
		browserIds.size || deviceCodeHash
			? {
					browserIds: [...browserIds],
					deviceCodeHash,
					retainUntil:
						Math.ceil(Date.now() / 1000) + deviceBrowserLifetimeSeconds,
				}
			: null
	const secure = isSecureRequest(request)
	const clearDevice = await clearAccountDeviceBrowsers(request, env, browsers)
	if (device)
		clearDevice.push(
			await serializeDeviceCookie({ env, secure, deviceCode: null }),
		)
	await revokeAuthSessions(env.APP_DB, keys, device)
	return { hadSession: signed.length > 0, clearDevice }
}

export async function revokeAuthSessions(
	db: D1Database,
	sessions: ReadonlyArray<RevocationKey>,
	deviceSignOut?: AccountDeviceSignOut | null,
) {
	if (!sessions.length && !deviceSignOut) return
	const now = Date.now()
	const device = deviceSignOut
		? prepareAccountDeviceSignOut(db, deviceSignOut)
		: null
	const deviceTargets = device
		? `UNION SELECT person_id, session_id FROM issued
		   UNION SELECT person_id, 'activation:' || session_id FROM issued`
		: ''
	// Only visit and picker rows point at replacements. A family ID alone
	// revokes just that sign-in. Follow replacements before clearing the
	// pointers, including a second switch made from a response we never saw.
	// UNION visits each key once even if several cookies refer to it.
	await db.batch([
		...(device ? [device.retire, device.cancel] : []),
		db
			.prepare('DELETE FROM revoked_auth_sessions WHERE expires_at < ?')
			.bind(now),
		db
			.prepare(
				`WITH RECURSIVE
				 ${device ? `issued(person_id, session_id) AS (${device.issued}),` : ''}
				 targets(person_id, session_id) AS MATERIALIZED (
				   SELECT json_extract(value, '$.personId'), json_extract(value, '$.sessionId')
				   FROM json_each(?)
				   ${deviceTargets}
				   UNION
				   SELECT r.replacement_person_id, r.replacement_session_id
				   FROM targets JOIN revoked_auth_sessions r USING (person_id, session_id)
				   WHERE r.replacement_session_id IS NOT NULL
				   UNION
				   SELECT r.replacement_person_id, 'activation:' || r.replacement_activation_id
				   FROM targets JOIN revoked_auth_sessions r USING (person_id, session_id)
				   WHERE r.replacement_activation_id IS NOT NULL
				 )
				 INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at)
				 SELECT person_id, session_id, ? FROM targets WHERE person_id IS NOT NULL
				 ON CONFLICT(person_id, session_id) DO UPDATE SET
				   requires_visit_check = 0,
				   retry_count = revoked_auth_sessions.retry_count + 1,
				   replacement_person_id = NULL, replacement_session_id = NULL, replacement_activation_id = NULL,
				   expires_at = MAX(revoked_auth_sessions.expires_at, excluded.expires_at)`,
			)
			.bind(
				...(device?.bindings ?? []),
				JSON.stringify(sessions),
				now + rememberedSessionMaxAgeMs,
			),
		...(device ? [device.clear] : []),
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
