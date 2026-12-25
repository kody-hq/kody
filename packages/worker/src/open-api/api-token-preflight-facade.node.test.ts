import { formatApiToken } from '@kody-internal/shared/api-token-format.ts'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { afterEach, expect, test, vi } from 'vitest'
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
	vi.useRealTimers()
	vi.restoreAllMocks()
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

const tokenId = 'a'.repeat(20)
const secret = 'B'.repeat(43)
const bearer = formatApiToken({ tokenId, secret })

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
	/**
	 * Let time pass with the isolate serving other tokens, so the flag stays
	 * read. Needs a faked `Date`.
	 */
	async function idle(ms: number, otherToken = otherBearer) {
		for (let passed = 0; passed < ms; passed += 30_000) {
			vi.setSystemTime(Date.now() + Math.min(30_000, ms - passed))
			await begin(otherToken).settled()
		}
		d1.trips.length = 0
	}
	return { d1, env, begin, ask, allowed, idle }
}

const otherBearer = formatApiToken({
	tokenId: 'c'.repeat(20),
	secret: 'D'.repeat(43),
})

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

	async function askWith(time: string | number | null | (() => string)) {
		isolate.d1.trips.length = 0
		const { preflight } = isolate.begin()
		const [from] = await isolate.ask(preflight!.env.APP_DB, [
			[grantRead, 'g1', typeof time === 'function' ? time() : time],
		])
		return from
	}

	// A check reads its clock after the request has started.
	expect(await askWith(() => new Date().toISOString())).toBe('batch')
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

const checks = [[userRead, 'u1']] as const

test('the isolate files what it remembers under the token id and a digest, and never holds the bearer or its secret', async () => {
	const isolate = await startIsolate()
	const kept: Array<unknown> = []
	const set = Map.prototype.set
	vi.spyOn(Map.prototype, 'set').mockImplementation(function (
		this: Map<unknown, unknown>,
		key: unknown,
		value: unknown,
	) {
		// A request's own header list holds its `Authorization` header.
		if (key !== 'authorization') kept.push(key, value)
		return set.call(this, key, value)
	})

	await isolate.allowed(checks)
	const next = await isolate.allowed(checks)
	isolate.begin().preflight!.refused()
	vi.restoreAllMocks()

	expect(next.from).toEqual(['batch'])
	const text = JSON.stringify(kept, (_, value: unknown) =>
		value instanceof Set ? [...value] : value,
	)
	expect(text).not.toContain(secret)
	expect(text).not.toContain(bearer)
	const keys = kept.filter(
		(entry): entry is string =>
			typeof entry === 'string' && entry.startsWith(`${tokenId}\n`),
	)
	// The saved statements and the refusal are filed under one key.
	expect(new Set(keys).size).toBe(1)
	expect(keys[0]).toMatch(/^a{20}\n[A-Za-z0-9_-]{43}$/)
})

test('another secret or another org never reads the statements of this bearer', async () => {
	const isolate = await startIsolate()
	await isolate.allowed(checks)

	async function sends(token: string, path: string) {
		isolate.d1.trips.length = 0
		const request = new Request(`https://api.kody.test${path}`, {
			headers: { Authorization: `Bearer ${token}` },
		})
		beginApiTokenPreflight({
			request,
			url: new URL(request.url),
			env: isolate.env,
			waitUntil: () => {},
		})
		await Promise.resolve()
		return isolate.d1.trips.length
	}

	expect(await sends(bearer, '/v1/me')).toBe(1)
	expect(await sends(bearer, '/v1/me?org=other')).toBe(0)
	expect(
		await sends(formatApiToken({ tokenId, secret: 'E'.repeat(43) }), '/v1/me'),
	).toBe(0)
})

test('remembered statements are dropped ten minutes after the request that saved them', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const isolate = await startIsolate()
	await isolate.allowed(checks)

	await isolate.idle(9.5 * 60_000)
	const inTime = await isolate.allowed(checks)
	await isolate.idle(10.5 * 60_000)
	const tooOld = await isolate.allowed(checks)
	const relearned = await isolate.allowed(checks)

	expect(inTime.from).toEqual(['batch'])
	// No batch is sent: the check reads the database itself.
	expect(tooOld).toEqual({ from: ['statement'], trips: [[userRead]] })
	expect(relearned.from).toEqual(['batch'])
})

test('a flag read that says off drops every remembered statement, so turning it on again starts from nothing', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const rows = [{ token_id: null, enabled: 1, rollout_percent: null }]
	const isolate = await startIsolate(rows)
	await isolate.allowed(checks)
	expect((await isolate.allowed(checks)).from).toEqual(['batch'])

	rows[0]!.enabled = 0
	await isolate.idle(30_000)
	expect(isolate.begin().preflight).toBeNull()
	rows[0]!.enabled = 1
	await isolate.idle(30_000)
	const afterOn = await isolate.allowed(checks)

	expect(afterOn).toEqual({ from: ['statement'], trips: [[userRead]] })
})

test('a request that began before the flag read as off does not put its statements back', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const rows = [{ token_id: null, enabled: 1, rollout_percent: null }]
	const isolate = await startIsolate(rows)
	const underWay = isolate.begin()
	await isolate.ask(underWay.preflight!.env.APP_DB, checks)

	rows[0]!.enabled = 0
	await isolate.idle(30_000)
	underWay.preflight!.finish()
	rows[0]!.enabled = 1
	await isolate.idle(30_000)

	expect((await isolate.allowed(checks)).from).toEqual(['statement'])
})

test('an "off" override drops that token\'s statements on its next request and leaves other tokens theirs', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const rows: Array<FlagRow> = [
		{ token_id: null, enabled: 1, rollout_percent: null },
	]
	const isolate = await startIsolate(rows)
	await isolate.allowed(checks)
	const other = isolate.begin(otherBearer)
	await isolate.ask(other.preflight!.env.APP_DB, checks)
	other.preflight!.finish()

	rows.push({ token_id: tokenId, enabled: 0, rollout_percent: null })
	await isolate.idle(30_000, bearer)
	expect(isolate.begin().preflight).toBeNull()
	rows.pop()
	await isolate.idle(30_000, bearer)
	const mine = await isolate.allowed(checks)
	isolate.d1.trips.length = 0
	const theirs = isolate.begin(otherBearer)
	const theirRows = await isolate.ask(theirs.preflight!.env.APP_DB, checks)

	expect(mine.from).toEqual(['statement'])
	expect(theirRows).toEqual(['batch'])
})

test('a request that overlaps a refused one does not put the statements back', async () => {
	// With statements already remembered, and with none.
	for (const remembered of [true, false]) {
		resetIsolateState()
		const fresh = await startIsolate()
		if (remembered) await fresh.allowed(checks)
		const overlapping = fresh.begin()
		await fresh.ask(overlapping.preflight!.env.APP_DB, checks)
		fresh.begin().preflight!.refused()
		overlapping.preflight!.finish()

		const afterRefusal = await fresh.allowed(checks)
		const afterAllowed = await fresh.allowed(checks)

		expect(afterRefusal).toEqual({ from: ['statement'], trips: [[userRead]] })
		// A request that began after the refusal is remembered again.
		expect(afterAllowed.from).toEqual(['batch'])
	}
})

test('a flood of refusals for other bearers cannot make an overlapping request save after its own bearer was refused', async () => {
	const isolate = await startIsolate()
	const overlapping = isolate.begin()
	await isolate.ask(overlapping.preflight!.env.APP_DB, checks)
	isolate.begin().preflight!.refused()
	// More refusals than the isolate keeps on record.
	for (let index = 0; index < 600; index++) {
		isolate
			.begin(
				formatApiToken({
					tokenId: String(index).padStart(20, 'f'),
					secret: 'G'.repeat(43),
				}),
			)
			.preflight!.refused()
	}
	overlapping.preflight!.finish()

	expect((await isolate.allowed(checks)).from).toEqual(['statement'])
})

test('a request that began before the flag read as off for its token does not save, with no statements stored for it', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const rows: Array<FlagRow> = [
		{ token_id: null, enabled: 1, rollout_percent: null },
	]
	const isolate = await startIsolate(rows)
	const underWay = isolate.begin()
	await isolate.ask(underWay.preflight!.env.APP_DB, checks)

	rows.push({ token_id: tokenId, enabled: 0, rollout_percent: null })
	await isolate.idle(30_000)
	expect(isolate.begin().preflight).toBeNull()
	underWay.preflight!.finish()
	rows.pop()
	await isolate.idle(30_000)

	expect((await isolate.allowed(checks)).from).toEqual(['statement'])
})

/** Replace the isolate's batch and count how many are sent. */
function replaceBatch(
	isolate: Awaited<ReturnType<typeof startIsolate>>,
	answer: (
		real: D1Database['batch'],
		statements: Array<D1PreparedStatement>,
	) => Promise<unknown>,
) {
	const real = isolate.d1.db.batch.bind(isolate.d1.db)
	const sent = { count: 0 }
	isolate.d1.db.batch = ((statements: Array<D1PreparedStatement>) => {
		sent.count++
		return answer(real, statements)
	}) as D1Database['batch']
	return sent
}

test('a batch that lands after the window answers nothing, even for a check that asked inside it, and none is sent for the next minute', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	consoleWarn.mockImplementation(() => {})
	const isolate = await startIsolate()
	await isolate.allowed(checks)
	let lateBy = 251
	const batches = replaceBatch(isolate, async (real, statements) => {
		const results = await real(statements)
		vi.setSystemTime(Date.now() + lateBy)
		return results
	})

	const late = await isolate.allowed(checks)
	lateBy = 250
	const next = await isolate.allowed(checks)
	await isolate.idle(59_000)
	const stillWaiting = await isolate.allowed(checks)
	await isolate.idle(1_000)
	const inTime = await isolate.allowed(checks)

	// The batch was sent, and the check then read the database itself.
	expect(late).toEqual({
		from: ['statement'],
		trips: [[userRead], [userRead]],
	})
	for (const request of [next, stillWaiting]) {
		expect(request).toEqual({ from: ['statement'], trips: [[userRead]] })
	}
	// The statements stayed remembered.
	expect(inTime).toEqual({ from: ['batch'], trips: [[userRead]] })
	expect(batches.count).toBe(2)
})

test('after a batch that fails none is sent for a minute, then two, and one that answers ends the wait', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	consoleWarn.mockImplementation(() => {})
	const isolate = await startIsolate()
	await isolate.allowed(checks)
	let failing = true
	const batches = replaceBatch(isolate, async (real, statements) => {
		if (failing) throw new Error('D1_ERROR: injected batch failure')
		return real(statements)
	})
	/** Requests sent while `ms` pass, and how many batches they sent. */
	async function during(ms: number) {
		const before = batches.count
		const first = await isolate.allowed(checks)
		expect(first.from).toEqual(['statement'])
		await isolate.idle(ms - 1_000)
		expect((await isolate.allowed(checks)).from).toEqual(['statement'])
		await isolate.idle(1_000)
		return batches.count - before
	}

	// One failed batch, then none for a minute.
	expect(await during(60_000)).toBe(1)
	// The batch tried after the minute fails too: none for two minutes.
	expect(await during(120_000)).toBe(1)
	failing = false
	// The batch tried after those answers, and so does the next.
	expect((await isolate.allowed(checks)).from).toEqual(['batch'])
	expect((await isolate.allowed(checks)).from).toEqual(['batch'])
	failing = true
	// A failure after a batch that answered waits one minute again.
	expect(await during(60_000)).toBe(1)
	failing = false
	expect((await isolate.allowed(checks)).from).toEqual(['batch'])
})

test('a check waits a quarter of a second for a batch that never answers, and none is sent for the next minute', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	consoleWarn.mockImplementation(() => {})
	const isolate = await startIsolate()
	await isolate.allowed(checks)
	let hanging = true
	const batches = replaceBatch(isolate, (real, statements) =>
		hanging ? new Promise(() => {}) : real(statements),
	)

	const startedAt = performance.now()
	const first = await isolate.allowed(checks)
	const waited = performance.now() - startedAt
	const next = await isolate.allowed(checks)
	const nextWaited = performance.now() - startedAt - waited
	hanging = false
	await isolate.idle(60_000)
	const afterAMinute = await isolate.allowed(checks)

	expect(first).toEqual({ from: ['statement'], trips: [[userRead]] })
	expect(waited).toBeGreaterThan(200)
	expect(waited).toBeLessThan(1_000)
	expect(next).toEqual({ from: ['statement'], trips: [[userRead]] })
	expect(nextWaited).toBeLessThan(100)
	expect(afterAMinute.from).toEqual(['batch'])
	expect(batches.count).toBe(2)
	expect(consoleWarn).toHaveBeenCalledWith(
		'api-token-preflight-batch-failed',
		expect.stringContaining('exceeded its 250ms deadline'),
	)
})

const orgRead = 'SELECT id FROM orgs WHERE id = ?'
const twoChecks = [
	[userRead, 'u1'],
	[orgRead, 'o1'],
] as const

/** Five requests that ask for the user, then stop the answers, then finish. */
async function requestsThatStop(
	isolate: Awaited<ReturnType<typeof startIsolate>>,
	stop: 'readDirectly' | 'handOver',
	afterStop: ReadonlyArray<readonly [string, string]> = [],
) {
	let sentAhead: Array<string> = []
	for (let sent = 0; sent < 5; sent++) {
		isolate.d1.trips.length = 0
		const { preflight } = isolate.begin()
		await isolate.ask(preflight!.env.APP_DB, checks)
		preflight![stop]()
		await isolate.ask(preflight!.env.APP_DB, afterStop)
		preflight!.finish()
		sentAhead = isolate.d1.trips[0]!.map((entry) => entry.sql)
	}
	return sentAhead
}

test('a statement the checks no longer ask for is dropped after four requests, also when each one stops the answers part-way', async () => {
	const isolate = await startIsolate()
	await isolate.allowed(twoChecks)

	expect(await requestsThatStop(isolate, 'readDirectly')).toEqual([userRead])
})

test('a statement a check sends itself after the answers stopped stays remembered', async () => {
	const isolate = await startIsolate()
	await isolate.allowed(twoChecks)

	expect(
		await requestsThatStop(isolate, 'readDirectly', [[orgRead, 'o1']]),
	).toEqual([userRead, orgRead])
})

test('a request handed over to a gate that is not seen keeps the statements it did not ask for', async () => {
	const isolate = await startIsolate()
	await isolate.allowed(twoChecks)

	expect(await requestsThatStop(isolate, 'handOver')).toEqual([
		userRead,
		orgRead,
	])
})
