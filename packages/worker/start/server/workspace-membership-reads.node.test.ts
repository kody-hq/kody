import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { provisionPersonalOrgForSqliteUser } from '#worker/test-support/personal-org-seed.ts'
import type * as testStart from '#worker/test-support/start-server-function.ts'

const native = vi.hoisted(() => ({
	env: {} as Env,
	request: undefined as unknown as Request,
}))
vi.mock('@tanstack/react-start', async () => {
	const { createTestServerFn } = await vi.importActual<typeof testStart>(
		'#worker/test-support/start-server-function.ts',
	)
	return {
		createServerFn: createTestServerFn,
		createServerOnlyFn: <T>(fn: T) => fn,
	}
})
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => native.request,
	setResponseHeader: () => {},
	setResponseStatus: () => {},
}))
vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get env() {
		return native.env
	},
}))
vi.mock('#app/env.ts', () => ({ getEnv: () => native.env }))
import { loadScopedCollection } from './collection-context.ts'
import { loadOrgSettings } from './org-management.ts'
import { verifySession } from './shell.ts'

const secret = 'test-cookie-secret-0123456789abcdef0123456789'
const personId = 'a'.repeat(64)
const now = '2026-01-01T00:00:00.000Z'

type Membership = 'personal' | 'workspace'

/** Which membership row a statement reads, or null for any other read. */
function membershipRead(sql: string): Membership | null {
	if (sql.includes('LEFT JOIN org_memberships') && sql.includes('o.slug IN'))
		return 'workspace'
	if (sql.includes('FROM users u') && sql.includes('JOIN org_memberships'))
		return 'personal'
	return null
}

/** Real rows and SQL. `before` runs ahead of each membership read. */
async function openWorkspace(
	before: (read: Membership) => Promise<void> = async () => {},
) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES ('ada', 'ada@example.com', 'x', ?)`,
		)
		.run(personId)
	await provisionPersonalOrgForSqliteUser(sqlite, {
		stableUserId: personId,
		username: 'ada',
	})
	for (const slug of ['team', 'other']) {
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?)`,
			)
			.run(`org-${slug}`, slug, slug, now, now)
	}
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES ('org-team', ?, 'owner', ?)`,
		)
		.run(personId, now)

	const reads: Array<Membership> = []
	const real = createD1FromSqlite(sqlite)
	const watch = (statement: D1PreparedStatement, read: Membership) =>
		new Proxy(statement, {
			get(target, method) {
				if (method === 'bind')
					return (...values: Array<unknown>) =>
						watch(target.bind(...values), read)
				if (method !== 'first' && method !== 'all')
					return Reflect.get(target, method)
				return async () => {
					reads.push(read)
					await before(read)
					return target[method]()
				}
			},
		})
	native.env = {
		COOKIE_SECRET: secret,
		APP_DB: {
			prepare(sql: string) {
				const read = membershipRead(sql)
				const statement = real.prepare(sql)
				return read ? watch(statement, read) : statement
			},
			batch: real.batch.bind(real),
		},
	} as unknown as Env
	return { sqlite, reads }
}

async function visit<T>(
	url: string,
	run: () => Promise<T>,
	options: { signedOut?: boolean; method?: string } = {},
) {
	setAuthSessionSecret(secret)
	const cookie = await createAuthCookie(
		{ stableUserId: personId, email: 'ada@example.com', rememberMe: false },
		true,
	)
	native.request = new Request(`https://kody.test${url}`, {
		method: options.method ?? 'GET',
		headers: options.signedOut ? {} : { Cookie: cookie },
	})
	vi.stubEnv('TSS_SERVER_FN_BASE', '/_serverFn/')
	try {
		return await runWithRequestContext(native.request, run)
	} finally {
		vi.unstubAllEnvs()
	}
}

const loadRuns = (orgSlug: string) =>
	loadScopedCollection({
		orgSlug,
		section: 'activity',
		returnTo: `/@${orgSlug}/-/activity`,
	})
const loadSettings = (slug: string) => loadOrgSettings({ data: { slug } })
/** The root route checks the session, then the page loader runs. */
const openDocument =
	(load: (slug: string) => Promise<unknown>) => async (slug: string) => {
		await verifySession({ data: { orgSlug: slug } })
		return load(slug)
	}

const pages = [
	['Runs click', '/_serverFn/runs', loadRuns],
	['Settings click', '/_serverFn/settings', loadSettings],
	['Runs document', '/@team/-/activity', openDocument(loadRuns)],
	['Settings document', '/@team/-/settings', openDocument(loadSettings)],
] as const

test.each(pages)(
	'%s starts both membership reads before either answers',
	async (_name, url, load) => {
		let answer = () => {}
		const answered = new Promise<void>((resolve) => {
			answer = resolve
		})
		const { reads } = await openWorkspace(() => answered)
		const page = visit(url, () => load('team'))
		try {
			await vi.waitFor(
				() => expect([...reads].sort()).toEqual(['personal', 'workspace']),
				{ timeout: 5_000 },
			)
		} finally {
			answer()
			await page
		}
		expect(reads).toHaveLength(2)
	},
)

test('a session check on its own reads only the workspace membership', async () => {
	const { reads } = await openWorkspace()
	await expect(
		visit('/_serverFn/verify', () =>
			verifySession({ data: { orgSlug: 'team' } }),
		),
	).resolves.toEqual({ actorKey: personId })
	expect(reads).toEqual(['workspace'])
})

test('a request that may write still reads each membership once', async () => {
	const { reads } = await openWorkspace()
	await visit('/_serverFn/runs', () => loadRuns('team'), { method: 'POST' })
	expect(reads).toEqual(['personal', 'workspace'])
})

const login = { options: { href: expect.stringContaining('/login?') } }
const missing = { isNotFound: true }
test.each(pages)(
	'%s keeps the login redirect and the not-found answer apart',
	async (_name, url, load) => {
		const signedOut = await openWorkspace()
		await expect(
			visit(url, () => load('team'), { signedOut: true }),
		).rejects.toMatchObject(login)
		expect(signedOut.reads).toEqual([])

		for (const column of ['suspended_at', 'deleting_at']) {
			const { sqlite, reads } = await openWorkspace()
			sqlite.prepare(`UPDATE users SET ${column} = ?`).run(now)
			await expect(visit(url, () => load('team'))).rejects.toMatchObject(login)
			expect(reads).toEqual([])
		}

		const { sqlite } = await openWorkspace()
		for (const slug of ['unknown', 'other']) {
			await expect(
				visit(url.replace('team', slug), () => load(slug)),
			).rejects.toMatchObject(missing)
		}
		sqlite
			.prepare(`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ?`)
			.run(now, personId)
		await expect(visit(url, () => load('team'))).rejects.toMatchObject(login)
	},
)

test.each(pages)(
	'%s reports a failed workspace read instead of signing the person out',
	async (_name, url, load) => {
		await openWorkspace(async (read) => {
			if (read === 'workspace') throw new Error('D1 unavailable')
		})
		await expect(visit(url, () => load('team'))).rejects.toThrow(
			'D1 unavailable',
		)
	},
)
