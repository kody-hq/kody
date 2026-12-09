import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { test, expect, vi, beforeEach } from 'vitest'
import { desktopAuthHash } from '#app/desktop-auth-request.ts'
const state = vi.hoisted(() => ({
	env: {} as Env,
	audit: vi.fn(),
	authenticate: vi.fn(),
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
import { handleDesktopCliGrant } from '#app/desktop-cli-grant.ts'
import {
	readParsedAuthSession,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import { desktopSessionHttp } from './desktop-session.ts'
let db: DatabaseSync
const code = 'c'.repeat(43)
const verifier = 'v'.repeat(43)
beforeEach(async () => {
	state.audit.mockReset().mockResolvedValue(undefined)
	state.authenticate.mockReset()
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
		'CREATE TABLE users (stable_user_id TEXT, email TEXT, email_verified_at TEXT, password_changed_at TEXT, deleted_at TEXT, deleting_at TEXT, suspended_at TEXT)',
	)
	db.prepare('INSERT INTO users (stable_user_id,email) VALUES (?,?)').run(
		'a'.repeat(64),
		'test@example.com',
	)
	const now = Date.now()
	db.prepare(
		'INSERT INTO desktop_login_grants VALUES (?, ?, ?, ?, ?, ?, ?)',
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
	state.authenticate.mockResolvedValue({
		ok: true,
		record: {
			created_via: createdVia,
			user_id: 'b'.repeat(64),
			created_at: new Date(Date.now() - 10_000).toISOString(),
			expires_at: new Date(Date.now() + 60_000).toISOString(),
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
