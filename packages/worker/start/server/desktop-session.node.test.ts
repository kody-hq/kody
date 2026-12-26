import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { test, expect, vi, beforeEach } from 'vitest'
import { desktopAuthHash } from '#app/desktop-auth-request.ts'
const state = vi.hoisted(() => ({
	env: {} as Env,
	audit: vi.fn(),
	authenticate: vi.fn(),
	browserUser: vi.fn(),
}))
vi.mock('./request-env.ts', () => ({ getStartRequestEnv: () => state.env }))
vi.mock('#worker/audit-log.ts', () => ({
	auditDatabaseFromEnv: vi.fn(),
	getRequestIp: () => undefined,
	logAuditEvent: state.audit,
}))
vi.mock('#worker/api-tokens/service.ts', () => ({
	authenticateApiToken: state.authenticate,
	getApiTokenIssuedAtMs: (record: { created_at: string }) =>
		Date.parse(record.created_at),
}))
vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: state.browserUser,
}))
import { handleDesktopCliGrant } from '#app/desktop-cli-grant.ts'
import {
	createAuthCookie,
	readParsedAuthSession,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import { isAuthSessionRevoked } from '#app/auth-session-revocation.ts'
import { desktopSessionHttp } from './desktop-session.ts'
let db: DatabaseSync
const code = 'c'.repeat(43)
const verifier = 'v'.repeat(43)
beforeEach(async () => {
	state.audit.mockReset().mockResolvedValue(undefined)
	state.authenticate.mockReset()
	state.browserUser.mockReset()
	db = new DatabaseSync(':memory:')
	db.exec(
		readFileSync(
			new URL(
				'../../migrations/0215-desktop-browser-login.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	db.exec(
		readFileSync(
			new URL(
				'../../migrations/0398-desktop-grant-source-token.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	db.exec(
		'CREATE TABLE users (stable_user_id TEXT, email TEXT, email_verified_at TEXT, password_changed_at TEXT, deleted_at TEXT, deleting_at TEXT, suspended_at TEXT)',
	)
	db.exec(
		'CREATE TABLE api_tokens (id TEXT, user_id TEXT, created_via TEXT, expires_at TEXT, revoked_at TEXT, rotated_at TEXT, deleted_at TEXT)',
	)
	for (const name of [
		'0396-revoked-auth-sessions.sql',
		'0463-desktop-package-app-grants.sql',
		'0519-browser-account-recovery.sql',
		'0520-browser-visit-rollback.sql',
		'0521-desktop-grant-visit.sql',
	])
		db.exec(
			readFileSync(
				new URL(`../../migrations/${name}`, import.meta.url),
				'utf8',
			),
		)
	db.prepare('INSERT INTO users (stable_user_id,email) VALUES (?,?)').run(
		'a'.repeat(64),
		'test@example.com',
	)
	const now = Date.now()
	db.prepare(
		'INSERT INTO desktop_login_grants VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
	).run(
		await desktopAuthHash(code),
		await desktopAuthHash(verifier),
		'a'.repeat(64),
		now - 10_000,
		now + 60_000,
		0,
		now + 60_000,
	)
	state.env = {
		COOKIE_SECRET: 'test-only-secret-0123456789abcdef0123456789',
		APP_DB: {
			batch: async (statements: Array<{ run: () => Promise<unknown> }>) =>
				Promise.all(statements.map((statement) => statement.run())),
			prepare: (sql: string) => ({
				bind: (...values: Array<string | number>) => ({
					first: async () => db.prepare(sql).get(...values) ?? null,
					run: async () => db.prepare(sql).run(...values),
				}),
			}),
		},
	} as unknown as Env
})

function mint(createdVia: string, extra: Record<string, unknown> = {}) {
	const expiresAt = new Date(Date.now() + 60_000).toISOString()
	db.prepare(
		'INSERT INTO api_tokens VALUES (?, ?, ?, ?, NULL, NULL, NULL)',
	).run('source-token', 'b'.repeat(64), createdVia, expiresAt)
	state.authenticate.mockResolvedValue({
		ok: true,
		record: {
			id: 'source-token',
			created_via: createdVia,
			org_binding: 'user',
			profile_id: null,
			user_id: 'b'.repeat(64),
			created_at: new Date(Date.now() - 10_000).toISOString(),
			expires_at: expiresAt,
			...extra,
		},
	})
	return desktopAuthHash(verifier).then((challenge) =>
		handleDesktopCliGrant(
			new Request('https://kody.test/desktop/cli-grant', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: 'Bearer test-bearer',
				},
				body: JSON.stringify({ challenge, personId: 'a'.repeat(64) }),
			}),
			state.env,
		),
	)
}

test.each(['cli-bootstrap', 'oidc-exchange', 'api'])(
	'%s tokens cannot mint a desktop grant',
	async (source) => {
		expect((await mint(source)).status).toBe(401)
		expect(state.audit).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'desktop_cli_grant',
				result: 'failure',
			}),
		)
		db.close()
	},
)

test.each([{ org_binding: 'org' }])(
	'a narrowed CLI credential cannot mint an unrestricted browser grant (%j)',
	async (narrowing) => {
		expect((await mint('cli-login', narrowing)).status).toBe(401)
		db.close()
	},
)

test('a profile-bound CLI login cannot mint a person-level desktop grant', async () => {
	db.prepare(
		'INSERT INTO users (stable_user_id, email, email_verified_at) VALUES (?, ?, ?)',
	).run('b'.repeat(64), 'second@example.com', new Date().toISOString())
	expect((await mint('cli-login', { profile_id: 'profile' })).status).toBe(401)
	expect(
		db
			.prepare('SELECT 1 FROM desktop_login_grants WHERE source_token_id = ?')
			.get('source-token'),
	).toBeUndefined()
	db.close()
})
test('a CLI grant is hashed, bound to the bearer owner, PKCE protected and single-use', async () => {
	const personId = 'b'.repeat(64)
	db.prepare(
		'INSERT INTO users (stable_user_id, email, email_verified_at) VALUES (?, ?, ?)',
	).run(personId, 'second@example.com', new Date().toISOString())
	const result = await mint('cli-login')
	expect(result.status).toBe(200)
	expect(result.headers.get('Cache-Control')).toContain('no-store')
	const { code } = await result.json<{ code: string }>()
	expect(
		db
			.prepare('SELECT 1 FROM desktop_login_grants WHERE code_hash = ?')
			.get(code),
	).toBeUndefined()
	expect((await redeem({ code, verifier: 'w'.repeat(43) })).status).toBe(400)
	const success = await redeem({ code, verifier })
	expect(success.status).toBe(204)
	const cookie = success.headers.get('Set-Cookie')!.split(';')[0]!
	setAuthSessionSecret(state.env.COOKIE_SECRET)
	const parsed = await readParsedAuthSession(
		new Request('https://kody.test', { headers: { Cookie: cookie } }),
	)
	expect(parsed?.session.stableUserId).toBe(personId)
	expect((await redeem({ code, verifier })).status).toBe(400)
	expect(state.audit).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'desktop_cli_grant',
			result: 'success',
			email: 'second@example.com',
		}),
	)
	expect(JSON.stringify(state.audit.mock.calls)).not.toContain('test-bearer')
	expect(JSON.stringify(state.audit.mock.calls)).not.toContain(code)
	expect(JSON.stringify(state.audit.mock.calls)).not.toContain(cookie)
	db.close()
})
test.each(['revoked_at', 'rotated_at', 'deleted_at', 'expires_at'])(
	'a CLI grant cannot redeem after its source token changes %s',
	async (column) => {
		db.prepare(
			'INSERT INTO users (stable_user_id, email, email_verified_at) VALUES (?, ?, ?)',
		).run('b'.repeat(64), 'second@example.com', new Date().toISOString())
		const result = await mint('cli-login')
		expect(result.status).toBe(200)
		const { code } = await result.json<{ code: string }>()
		db.prepare(`UPDATE api_tokens SET ${column} = ? WHERE id = ?`).run(
			new Date(Date.now() - 1_000).toISOString(),
			'source-token',
		)
		const rejected = await redeem({ code, verifier })
		expect(rejected.status).toBe(400)
		expect(rejected.headers.has('Set-Cookie')).toBe(false)
		db.close()
	},
)
function redeem(
	body: unknown = { code, verifier },
	headers: Record<string, string> = {},
) {
	return desktopSessionHttp({
		request: new Request('https://kody.test/desktop/session', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify(body),
		}),
	})
}
test('PKCE rejects a wrong verifier without consuming the code, success sets only an HttpOnly cookie and replay fails', async () => {
	expect((await redeem({ code, verifier: 'w'.repeat(43) })).status).toBe(400)
	const success = await redeem()
	expect(success.status).toBe(204)
	expect(success.headers.get('Set-Cookie')).toMatch(
		/^__Host-kody_session=.*HttpOnly/i,
	)
	expect(success.headers.get('Set-Cookie')).toContain('Secure')
	expect(await success.text()).toBe('')
	expect((await redeem()).status).toBe(400)
	db.close()
})
test.each(['expires_at', 'session_expires_at'])(
	'expired %s cannot create a session',
	async (column) => {
		db.exec(`UPDATE desktop_login_grants SET ${column} = 0`)
		expect((await redeem()).status).toBe(400)
		db.close()
	},
)
test.each(['deleted_at', 'deleting_at', 'suspended_at', 'password_changed_at'])(
	'%s blocks a pending handoff',
	async (column) => {
		db.prepare(`UPDATE users SET ${column} = ?`).run(new Date().toISOString())
		expect((await redeem()).status).toBe(400)
		db.close()
	},
)
test('cross-origin and non-JSON redemption fail before consuming a grant', async () => {
	expect(
		(await redeem(undefined, { Origin: 'https://evil.test' })).status,
	).toBe(400)
	expect(
		(await redeem(undefined, { 'Content-Type': 'text/plain' })).status,
	).toBe(400)
	expect((await redeem()).status).toBe(204)
	db.close()
})

async function issuePackageGrant(
	issuedAt = Date.now() - 15 * 86_400_000,
	activationId?: string,
) {
	const personId = 'a'.repeat(64)
	const sid = 'a'.repeat(32)
	setAuthSessionSecret(state.env.COOKIE_SECRET)
	const source = await createAuthCookie(
		{
			stableUserId: personId,
			email: 'test@example.com',
			rememberMe: true,
		},
		true,
		issuedAt,
		sid,
		activationId,
	)
	const body = {
		kind: 'package-app-grant',
		challenge: await desktopAuthHash(verifier),
		accountId: personId,
	}
	state.browserUser.mockResolvedValue({ sessionUserId: personId })
	const response = await redeem(body, { Cookie: source.split(';')[0]! })
	expect(response.status).toBe(200)
	const { code } = (await response.json()) as { code: string }
	return { code, personId, sid, issuedAt, source, body }
}

test('package-app handoff issues a nonrenewable cookie in the same revocation family and never copies the source cookie', async () => {
	const grant = await issuePackageGrant()
	expect((await redeem({ code: grant.code, verifier })).status).toBe(400)
	expect(
		(
			await redeem({
				kind: 'package-app-session',
				code: grant.code,
				verifier: 'w'.repeat(43),
			})
		).status,
	).toBe(400)
	const redemption = { kind: 'package-app-session', code: grant.code, verifier }
	const session = await redeem(redemption)
	expect(session.status).toBe(204)
	const cookie = session.headers.get('Set-Cookie')!
	expect(cookie.split(';')[0]).not.toBe(grant.source.split(';')[0])
	const parsed = await readParsedAuthSession(
		new Request('https://kody.test', {
			headers: { Cookie: cookie.split(';')[0]! },
		}),
	)
	expect(parsed).toMatchObject({
		issuedAt: grant.issuedAt,
		sessionId: grant.sid,
		activationId: grant.sid,
		desktopPackageApp: true,
		setCookie: null,
	})
	expect(
		(await redeem(grant.body, { Cookie: cookie.split(';')[0]! })).status,
	).toBe(400)
	expect((await redeem(redemption)).status).toBe(400)
	db.close()
})

test('sign-out of the source session invalidates an unredeemed helper grant', async () => {
	const grant = await issuePackageGrant()
	db.prepare(
		'INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at) VALUES (?, ?, ?)',
	).run(grant.personId, grant.sid, Date.now() + 60_000)
	expect(
		(await redeem({ kind: 'package-app-session', code: grant.code, verifier }))
			.status,
	).toBe(400)
	db.close()
})

test.each([undefined, 'b'.repeat(32)])(
	'a desktop grant expires with its issuing visit, including a restored visit (%s)',
	async (activationId) => {
		const grant = await issuePackageGrant(undefined, activationId)
		db.prepare(
			`INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at, requires_visit_check)
			 VALUES (?, ?, ?, 1), (?, ?, ?, 0)`,
		).run(
			grant.personId,
			grant.sid,
			Date.now() + 60_000,
			grant.personId,
			'activation:' + (activationId ?? grant.sid),
			Date.now() + 60_000,
		)
		const exchange = (code: string) =>
			redeem({ kind: 'package-app-session', code, verifier })
		const refused = await exchange(grant.code)
		expect(refused.status).toBe(400)
		expect(refused.headers.has('Set-Cookie')).toBe(false)

		// Returning to the same saved account creates a different visit.
		const restoredId = 'c'.repeat(32)
		const restored = await issuePackageGrant(grant.issuedAt, restoredId)
		const response = await exchange(restored.code)
		expect(response.status).toBe(204)
		const parsed = await readParsedAuthSession(
			new Request('https://kody.test', {
				headers: { Cookie: response.headers.get('Set-Cookie')!.split(';')[0]! },
			}),
		)
		expect(parsed).toMatchObject({
			desktopPackageApp: true,
			sessionId: grant.sid,
			activationId: restoredId,
		})
		const helper = {
			personId: parsed!.session.stableUserId,
			sessionId: parsed!.sessionId!,
			activationId: parsed!.activationId,
		}
		expect(await isAuthSessionRevoked(state.env.APP_DB, helper)).toBe(false)
		db.prepare(
			'INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at) VALUES (?, ?, ?)',
		).run(grant.personId, 'activation:' + restoredId, Date.now() + 60_000)
		expect(await isAuthSessionRevoked(state.env.APP_DB, helper)).toBe(true)
		db.close()
	},
)

test('a pending grant from the previous Worker still works for an uninterrupted sign-in', async () => {
	const grant = await issuePackageGrant()
	db.exec('UPDATE desktop_package_app_grants SET source_activation_id = NULL')
	const response = await redeem({
		kind: 'package-app-session',
		code: grant.code,
		verifier,
	})
	expect(response.status).toBe(204)
	const parsed = await readParsedAuthSession(
		new Request('https://kody.test', {
			headers: { Cookie: response.headers.get('Set-Cookie')!.split(';')[0]! },
		}),
	)
	expect(parsed?.activationId).toBe(grant.sid)
	db.close()
})

test('a grant issued by an older Worker cannot bypass a visit check', async () => {
	const grant = await issuePackageGrant()
	db.exec('UPDATE desktop_package_app_grants SET source_activation_id = NULL')
	db.prepare(
		'INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at, requires_visit_check) VALUES (?, ?, ?, 1)',
	).run(grant.personId, grant.sid, Date.now() + 60_000)
	const response = await redeem({
		kind: 'package-app-session',
		code: grant.code,
		verifier,
	})
	expect(response.status).toBe(400)
	expect(response.headers.has('Set-Cookie')).toBe(false)
	db.close()
})

test('package-app grants require the account the host verified', async () => {
	const grant = await issuePackageGrant()
	const response = await redeem(
		{ ...grant.body, accountId: 'b'.repeat(64) },
		{ Cookie: grant.source.split(';')[0]! },
	)
	expect(response.status).toBe(400)
	db.close()
})

test('package-app redemption rejects a source session with less than one second left', async () => {
	const now = Date.now()
	const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
	try {
		const grant = await issuePackageGrant(now - 30 * 86_400_000 + 1500)
		clock.mockReturnValue(now + 1000)
		const response = await redeem({
			kind: 'package-app-session',
			code: grant.code,
			verifier,
		})
		expect(response.status).toBe(400)
		expect(response.headers.has('Set-Cookie')).toBe(false)
	} finally {
		clock.mockRestore()
		db.close()
	}
})

test('the login response waits for its audit write', async () => {
	let finishAudit: (() => void) | undefined
	state.audit.mockImplementation(
		() =>
			new Promise<void>((resolve) => {
				finishAudit = resolve
			}),
	)
	let completed = false
	const response = redeem().then((response) => {
		completed = true
		return response
	})
	await vi.waitFor(() => expect(state.audit).toHaveBeenCalledOnce())
	expect(completed).toBe(false)
	finishAudit!()
	expect((await response).status).toBe(204)
	db.close()
})
