import { formatApiToken } from '@kody-internal/shared/api-token-format.ts'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { afterEach, expect, test } from 'vitest'
import {
	installD1ReplicaReads,
	runOnD1Primary,
} from '#worker/d1-replica-reads.ts'
import { beginApiTokenPreflight } from '#worker/open-api/api-token-preflight.ts'
import {
	getRequestContext,
	runWithRequestContext,
} from '#worker/request-context.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'

afterEach(() => {
	resetIsolateState()
})

type Sent = { sql: string; binds: Array<unknown>; by: 'primary' | 'session' }
type FlagRow = {
	token_id: string | null
	enabled: number
	rollout_percent: number | null
}

const flagOn: Array<FlagRow> = [
	{ token_id: null, enabled: 1, rollout_percent: null },
]

/**
 * A D1 binding that records each round trip and says in every row whether a
 * batch or a statement sent by itself read it.
 */
function fakeD1(flagRows: Array<FlagRow>) {
	const trips: Array<Array<Sent>> = []
	const sessions: Array<string> = []
	function queries(by: Sent['by']) {
		function statement(sql: string, binds: Array<unknown> = []) {
			const run = async () => {
				if (sql.includes('feature_flags f')) {
					return { results: flagRows, success: true, meta: {} }
				}
				trips.push([{ sql, binds, by }])
				return { results: [{ from: 'statement', by }], success: true, meta: {} }
			}
			return {
				sent: { sql, binds, by },
				bind: (...values: Array<unknown>) => statement(sql, values),
				all: run,
				run,
				first: async () => (await run()).results[0] ?? null,
				raw: async () => [],
			} as unknown as D1PreparedStatement
		}
		return {
			prepare: (sql: string) => statement(sql),
			async batch(statements: Array<D1PreparedStatement>) {
				const sent = statements.map(
					(entry) => (entry as unknown as { sent: Sent }).sent,
				)
				trips.push(sent.map((entry) => ({ ...entry, by })))
				return sent.map(() => ({
					results: [{ from: 'batch', by }],
					success: true,
					meta: {},
				}))
			},
		}
	}
	const db = {
		...queries('primary'),
		withSession(start: string) {
			sessions.push(start)
			return { ...queries('session'), getBookmark: () => null }
		},
	} as unknown as D1Database
	return { db, trips, sessions }
}

const bearer = formatApiToken({
	tokenId: 'a'.repeat(20),
	secret: 'B'.repeat(43),
})

/** A new isolate that has read the flag. */
async function startIsolate(flagRows = flagOn) {
	const d1 = fakeD1(flagRows)
	const env = { APP_DB: d1.db } as unknown as Env
	function begin(token = bearer) {
		const pending: Array<Promise<unknown>> = []
		const request = new Request('https://api.kody.test/v1/me', {
			headers: { Authorization: `Bearer ${token}` },
		})
		const preflight = beginApiTokenPreflight({
			request,
			url: new URL(request.url),
			env,
			waitUntil: (promise) => pending.push(promise),
		})
		return { preflight, settled: () => Promise.all(pending) }
	}
	// The first request of an isolate only starts the flag read.
	const first = begin()
	expect(first.preflight).toBeNull()
	await first.settled()

	type Statement = readonly [
		sql: string,
		...binds: Array<string | number | null>,
	]
	/** The checks of one request, sent one after another. */
	async function ask(
		database: D1Database,
		statements: ReadonlyArray<Statement>,
	) {
		const from: Array<string> = []
		for (const [sql, ...binds] of statements) {
			const row = await database
				.prepare(sql)
				.bind(...binds)
				.first<{ from: string }>()
			from.push(row!.from)
		}
		return from
	}
	/** One allowed request. Returns where each row came from and what was sent. */
	async function allowed(statements: ReadonlyArray<Statement>) {
		d1.trips.length = 0
		const { preflight } = begin()
		const from = await ask(preflight!.env.APP_DB, statements)
		preflight!.finish()
		return { from, trips: d1.trips.map((trip) => trip.map((sent) => sent.sql)) }
	}
	return { d1, env, begin, ask, allowed }
}

const userRead = 'SELECT id FROM users WHERE id = ?'

test.each([
	['a comma join', 'SELECT u.id FROM users u, secrets s WHERE u.id = ?'],
	['a comma join with no alias', 'SELECT id FROM users, secrets WHERE id = ?'],
	[
		'a comma join after AS',
		'SELECT u.id FROM users AS u, secrets WHERE u.id = ?',
	],
	['a quoted table', 'SELECT id FROM"secrets" WHERE id = ?'],
	[
		'a quoted table beside a listed one',
		'SELECT u.id FROM users u JOIN"secrets" s ON s.id = u.id WHERE u.id = ?',
	],
	['a bracketed table', 'SELECT id FROM [secrets] WHERE id = ?'],
	['a backquoted table', 'SELECT id FROM `secrets` WHERE id = ?'],
	[
		'a parenthesised join',
		'SELECT u.id FROM users u JOIN(secrets) ON 1 = 1 WHERE u.id = ?',
	],
	['a parenthesised table', 'SELECT id FROM (secrets) WHERE id = ?'],
	[
		'a subquery in a join',
		'SELECT u.id FROM users u JOIN (SELECT id FROM secrets) s ON s.id = u.id WHERE u.id = ?',
	],
	['a qualified table', 'SELECT id FROM main.users WHERE id = ?'],
	['a table function', 'SELECT value FROM json_each(?)'],
	[
		'a comment before a comma join',
		'SELECT id FROM users /* note */ , secrets WHERE id = ?',
	],
	[
		'a line comment before a comma join',
		'SELECT id FROM users -- note\n, secrets WHERE id = ?',
	],
	[
		'a second statement',
		'SELECT id FROM users WHERE id = ?; SELECT id FROM secrets',
	],
	[
		'a natural join to an unlisted table',
		'SELECT u.id FROM users u NATURAL JOIN secrets WHERE u.id = ?',
	],
	['an unlisted table', 'SELECT id FROM secrets WHERE id = ?'],
	['an unclosed string', "SELECT id FROM users WHERE id = ? AND name = 'x"],
	['no table', 'SELECT ?'],
])('a statement with %s is never sent ahead', async (_, sql) => {
	const isolate = await startIsolate()
	const checks = [
		[userRead, 'u1'],
		[sql, 'u1'],
	] as const
	await isolate.allowed(checks)

	const next = await isolate.allowed(checks)
	const third = await isolate.allowed(checks)

	for (const request of [next, third]) {
		expect(request.trips).toEqual([[userRead], [sql]])
		expect(request.from).toEqual(['batch', 'statement'])
	}
})

test.each([
	['one listed table', 'SELECT id FROM orgs WHERE id = ?'],
	[
		'joins of listed tables with aliases',
		'SELECT u.id FROM users u INNER JOIN orgs AS o ON o.id = u.personal_org_id LEFT JOIN org_memberships m ON m.org_id = o.id WHERE u.id = ?',
	],
	[
		'a listed table in a nested select',
		'SELECT id FROM orgs WHERE id = ? AND EXISTS (SELECT 1 FROM org_memberships m WHERE m.org_id = orgs.id)',
	],
	[
		'table words inside a string',
		"SELECT id FROM orgs WHERE id = ? AND slug <> 'from secrets, it''s'",
	],
])('a statement with %s is sent ahead', async (_, sql) => {
	const isolate = await startIsolate()
	const checks = [
		[userRead, 'u1'],
		[sql, 'u1'],
	] as const
	await isolate.allowed(checks)

	const next = await isolate.allowed(checks)

	expect(next.trips).toEqual([[userRead, sql]])
	expect(next.from).toEqual(['batch', 'batch'])
})

test('only the time of the check may differ from the statement sent ahead, and no bound value can pass for it', async () => {
	const isolate = await startIsolate()
	const grantRead = 'SELECT id FROM grants WHERE id = ? AND expires_at > ?'
	await isolate.allowed([[grantRead, 'g1', new Date().toISOString()]])

	async function askWith(time: string | number | null) {
		isolate.d1.trips.length = 0
		const { preflight } = isolate.begin()
		const [from] = await isolate.ask(preflight!.env.APP_DB, [
			[grantRead, 'g1', time],
		])
		return from
	}

	expect(await askWith(new Date().toISOString())).toBe('batch')
	for (const value of [
		'\u0001clock',
		null,
		0,
		'',
		'2020-01-01T00:00:00.000Z',
		new Date(Date.now() + 60_000).toISOString(),
		new Date(Date.now() - 60_000).toISOString(),
	]) {
		expect(await askWith(value)).toBe('statement')
	}
})

test('a statement that is not a plain SELECT ends the answers for the rest of the request, as the profile read of a profile-scoped token does', async () => {
	const isolate = await startIsolate()
	const tokenRead = 'SELECT id FROM api_tokens WHERE id = ?'
	const profileRead =
		'WITH RECURSIVE chain(id) AS (SELECT id FROM profiles WHERE id = ?) SELECT id FROM chain'
	const checks = [
		[tokenRead, 't1'],
		[profileRead, 'p1'],
		[userRead, 'u1'],
	] as const

	const first = await isolate.allowed(checks)
	const second = await isolate.allowed(checks)
	const third = await isolate.allowed(checks)

	expect(first.trips).toEqual([[tokenRead], [profileRead], [userRead]])
	// Only the read before the profile read is remembered, so the batch is
	// that one statement and the request makes as many round trips as it
	// does without the batch.
	for (const request of [second, third]) {
		expect(request.trips).toEqual([[tokenRead], [profileRead], [userRead]])
		expect(request.from).toEqual(['batch', 'statement', 'statement'])
	}
})

test('the batch reads the primary in a request that reads a replica, so a check sent to the primary is answered with primary rows', async () => {
	const isolate = await startIsolate()
	installD1ReplicaReads(isolate.env)
	const request = new Request('https://api.kody.test/v1/me')
	const checks = [
		[userRead, 'u1'],
		['SELECT id FROM orgs WHERE id = ?', 'o1'],
	] as const

	await runWithRequestContext(request, async () => {
		getRequestContext(request)!.d1ReplicaReads = {
			start: 'first-unconstrained',
			allowed: true,
		}
		// The checks read the replica session one by one.
		const learned = await isolate.allowed(checks)
		expect(learned.from).toEqual(['statement', 'statement'])
		expect(isolate.d1.trips.flat().map((sent) => sent.by)).toEqual([
			'session',
			'session',
		])

		isolate.d1.trips.length = 0
		const { preflight } = isolate.begin()
		const db = preflight!.env.APP_DB
		const onPrimary = await runOnD1Primary(() =>
			db.prepare(userRead).bind('u1').first<{ from: string; by: string }>(),
		)
		const plain = await db
			.prepare('SELECT id FROM orgs WHERE id = ?')
			.bind('o1')
			.first<{ from: string; by: string }>()

		expect(onPrimary).toEqual({ from: 'batch', by: 'primary' })
		expect(plain).toEqual({ from: 'batch', by: 'primary' })
		expect(isolate.d1.trips).toEqual([
			[
				{ sql: userRead, binds: ['u1'], by: 'primary' },
				{
					sql: 'SELECT id FROM orgs WHERE id = ?',
					binds: ['o1'],
					by: 'primary',
				},
			],
		])
	})
})

function overrides(count: number, enabled: number, prefix: string) {
	return Array.from({ length: count }, (_, index) => ({
		token_id: `${prefix}${String(index).padStart(19, '0')}`,
		enabled,
		rollout_percent: null,
	}))
}

const listedOff = formatApiToken({
	tokenId: `x${'0'.repeat(19)}`,
	secret: 'B'.repeat(43),
})

test('more "off" overrides than the flag read returns turn the batch off for everyone', async () => {
	consoleWarn.mockImplementation(() => {})
	const isolate = await startIsolate([...flagOn, ...overrides(2_001, 0, 'x')])

	expect(isolate.begin().preflight).toBeNull()
	expect(isolate.begin(listedOff).preflight).toBeNull()
	expect(consoleWarn).toHaveBeenCalledWith(
		'api-token-preflight-flag-overrides-over-cap',
	)
})

test('when only "on" overrides are cut off, every "off" override still applies and the rest follow the global row', async () => {
	const isolate = await startIsolate([
		...flagOn,
		...overrides(1, 0, 'x'),
		...overrides(2_000, 1, 'y'),
	])

	expect(isolate.begin(listedOff).preflight).toBeNull()
	expect(isolate.begin().preflight).not.toBeNull()
})

test('with no global row an "on" override turns the batch on for that token only', async () => {
	const isolate = await startIsolate([
		{ token_id: 'a'.repeat(20), enabled: 1, rollout_percent: null },
	])

	expect(isolate.begin().preflight).not.toBeNull()
	expect(isolate.begin(listedOff).preflight).toBeNull()
})
