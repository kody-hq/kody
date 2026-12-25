/**
 * One D1 round trip for the checks an API-token request makes before its
 * operation runs, behind the `api-token-one-batch-signin` flag.
 *
 * Today's path reads the token row, the user row, roles, the workspace
 * binding, the access epoch, the access cache row and the account state one
 * after the other: up to eight sequential waits on D1 before the first read
 * of real work. Every one of those reads is decided by the row before it
 * only in which ids it binds, and for one token and one `?org=` those ids
 * are the same on every request.
 *
 * So this module does not re-implement any check. It:
 *
 * 1. remembers, per isolate, which read statements (SQL text and bound
 *    values) the unchanged checks of the last allowed request sent;
 * 2. sends those statements in one `batch` when the next request with the
 *    same bearer and `?org=` arrives;
 * 3. hands the unchanged checks a database that answers a statement from
 *    that batch when its SQL text and bound values are identical, and sends
 *    anything else to D1 as before.
 *
 * What is remembered is only which questions to ask. Every answer a check
 * sees was read from D1 during the request that uses it, and the code that
 * decides on it is the code that runs with the flag off. A revoked token, a
 * removed member, a changed grant or a suspended account changes the rows
 * the batch returns, and so the decision, on the next request.
 *
 * Freshness. The batch reads every row as the request starts, where the
 * one-by-one checks read each row when they reach it. A check is answered
 * from the batch only while all of these hold, and otherwise reads D1:
 *
 * - at most {@link answerWindowMs} have passed since the batch was sent, so
 *   no answer is older than the row the check would have read itself by more
 *   than that;
 * - nothing has started to read the request body, the one wait whose length
 *   the client chooses, so a check that runs after the body reads D1 exactly
 *   as it does with the flag off;
 * - the request has not written, opened a session or sent a statement this
 *   module cannot read.
 *
 * When the guess is wrong (another org, a rotated token, a changed personal
 * org), the checks ask for statements the batch did not carry and those go
 * to D1 one by one, as today. When the batch fails, every statement does.
 * A request the checks refuse forgets the token's statements, so a refused
 * bearer sent again gets no batch. Nothing here can turn a refusal into an
 * allow: it has no decision to make.
 */
import {
	parseApiToken,
	readBearerApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import { ecpRunHeader } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { fnv1a32 } from '@kody-internal/shared/fnv1a.ts'
import {
	isolateCollection,
	isolateState,
} from '@kody-internal/shared/isolate-state.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { apiTokenOneBatchSigninFlagKey } from '#universal/feature-flags/registry.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'

/**
 * Tables the remembered statements may read: the token, the person, their
 * site roles, the org and its membership, grants (with the rows a grant's
 * target and subject are checked against) and the derived access cache. A
 * statement that names any other table is never remembered or answered from
 * the batch, so a read added to the checks later is untouched until someone
 * lists its table here.
 */
const preflightTables: ReadonlySet<string> = new Set([
	'api_tokens',
	'users',
	'user_roles',
	'roles',
	'role_permissions',
	'permissions',
	'orgs',
	'org_memberships',
	'all_grants',
	// The tables the `all_grants` view reads, for checks that read them directly.
	'grants',
	'chat_grants',
	'grant_permissions',
	'saved_packages',
	'chat_rooms',
	'teams',
	'team_members',
	'access_cache',
])

const maxStatementsPerPlan = 24
const maxBindsPerStatement = 32
const maxSqlLength = 8_000
const maxPlans = 500
/** A remembered statement the checks stop asking for is dropped after this many requests. */
const maxUnusedRequests = 4
const batchDeadlineMs = 3_000
/**
 * How long after the batch was sent a check may still be answered from it.
 * The checks of an ordinary request all ask within one database wait of the
 * request starting (tens of milliseconds), and with the flag off the first
 * row they read is already several waits old when the last check decides, so
 * one second is no staler than the one-by-one checks are on a slow day. A
 * request that takes longer (a slow batch, a slow budget gate) reads D1.
 */
const answerWindowMs = 1_000
/** The flag is read again this long after the last read was sent. */
const flagRefreshMs = 30_000
/** A flag value read longer ago than this is off. */
const flagMaxAgeMs = 60_000
/** A flag read that has not answered by now has failed. */
const flagReadDeadlineMs = 10_000
const maxFlagTokenOverrides = 2_000

type BoundValue = string | number | null

type PlannedRead = {
	sql: string
	binds: Array<BoundValue>
	/** Positions in `binds` that hold the time of the check. */
	clocks: Array<number>
	/** Consecutive requests whose checks did not ask for it. */
	unused: number
}

type Plan = {
	reads: Array<PlannedRead>
	/**
	 * SQL texts whose bound values differed between two requests in a row (a
	 * timestamp, say). Sending them ahead can never match, so they are not.
	 */
	volatile: Set<string>
	/** SQL texts seen once with changed bound values. */
	changedOnce: Set<string>
}

const plans = isolateCollection(new Map<string, Plan>())

function isBoundValue(value: unknown): value is BoundValue {
	return (
		value === null ||
		typeof value === 'string' ||
		(typeof value === 'number' && Number.isFinite(value))
	)
}

const eligibleSql = isolateCollection(new Map<string, boolean>())

/** Anything that is not a plain `SELECT` is treated as a write. */
function isReadSql(sql: string) {
	return /^\s*SELECT\b/i.test(sql)
}

const sqlTokenPattern = /[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|\?\d*|\S/g
const plainIdentifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Words that can follow a table name and are not its alias. */
const afterTableKeywords: ReadonlySet<string> = new Set([
	'where',
	'join',
	'inner',
	'left',
	'right',
	'full',
	'cross',
	'natural',
	'on',
	'using',
	'group',
	'order',
	'limit',
	'union',
	'except',
	'intersect',
	'having',
	'window',
])

/**
 * Whether every table the statement reads is one of {@link preflightTables},
 * by a parser that refuses what it does not fully understand: a quoted or
 * bracketed name, a comment, a second statement, a `FROM` or `JOIN` not
 * followed by a plain listed name (a subquery, a parenthesised or qualified
 * name, a table function), and a comma after a table (a comma join).
 */
function readsOnlyPreflightTables(sql: string) {
	// String literals cannot name a table; an unclosed one is not understood.
	const text = sql.replace(/'(?:[^']|'')*'/g, ' ')
	if (/["`'[\];]|--|\/\*/.test(text)) return false
	const tokens = text.match(sqlTokenPattern) ?? []
	let tables = 0
	for (let index = 0; index < tokens.length; index++) {
		const word = tokens[index]!.toLowerCase()
		if (word !== 'from' && word !== 'join') continue
		const table = tokens[index + 1]
		if (!table || !plainIdentifierPattern.test(table)) return false
		if (!preflightTables.has(table.toLowerCase())) return false
		tables++
		// Past the table and its alias, a comma names another table.
		let next = index + 2
		if (tokens[next]?.toLowerCase() === 'as') next++
		const alias = tokens[next]
		if (
			alias &&
			plainIdentifierPattern.test(alias) &&
			!afterTableKeywords.has(alias.toLowerCase())
		) {
			next++
		}
		const follower = tokens[next]
		if (follower === ',' || follower === '.' || follower === '(') return false
	}
	return tables > 0
}

/** A plain `SELECT` that reads only {@link preflightTables}. */
function isPreflightRead(sql: string) {
	const known = eligibleSql.get(sql)
	if (known !== undefined) return known
	const eligible =
		sql.length <= maxSqlLength &&
		isReadSql(sql) &&
		readsOnlyPreflightTables(sql)
	if (eligibleSql.size >= 2_000) eligibleSql.clear()
	eligibleSql.set(sql, eligible)
	return eligible
}

const clockSkewMs = 5_000
const isoInstantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const expiryPlaceholders = isolateCollection(new Map<string, Array<number>>())

/**
 * Placeholder positions that compare an expiry column with the time of the
 * check (`expires_at > ?`). Numbered placeholders are never matched.
 */
function expiryPlaceholderPositions(sql: string) {
	const known = expiryPlaceholders.get(sql)
	if (known) return known
	const positions: Array<number> = []
	if (!/\?\d/.test(sql)) {
		let index = 0
		for (const match of sql.matchAll(/\?/g)) {
			if (/expires_at\s*>\s*$/.test(sql.slice(0, match.index))) {
				positions.push(index)
			}
			index++
		}
	}
	if (expiryPlaceholders.size >= 2_000) expiryPlaceholders.clear()
	expiryPlaceholders.set(sql, positions)
	return positions
}

/**
 * The positions in `binds` that hold "now" for an expiry comparison: the
 * placeholder is `expires_at > ?` and the value is an instant within
 * {@link clockSkewMs} of `nowMs`. These are the only bound values that may
 * differ between the statement sent ahead and the statement a check sends:
 * the batch asks "unexpired when the request started" and the check, a few
 * milliseconds later, "unexpired now".
 */
function clockPositions(
	sql: string,
	binds: ReadonlyArray<BoundValue>,
	nowMs: number,
) {
	return expiryPlaceholderPositions(sql).filter((position) => {
		const value = binds[position]
		if (typeof value !== 'string' || !isoInstantPattern.test(value)) {
			return false
		}
		return Math.abs(Date.parse(value) - nowMs) <= clockSkewMs
	})
}

/**
 * Statement identity: SQL text, which positions hold a clock, and the other
 * bound values. The clock positions are part of the key, so no bound value
 * can stand in for a masked clock.
 */
function readKey(
	sql: string,
	binds: ReadonlyArray<BoundValue>,
	clocks: ReadonlyArray<number>,
) {
	const others = clocks.length
		? binds.map((value, index) => (clocks.includes(index) ? null : value))
		: binds
	return JSON.stringify([sql, clocks, others])
}

type FlagValue = {
	global: { enabled: boolean; percent: number | null } | null
	/** Token ids of people with a user override, and the override's value. */
	tokens: Map<string, boolean>
}

type FlagRead = { sentAt: number; settled: Promise<void> | null }

type FlagState = {
	/** What the last read that answered said; null after one that failed. */
	value: FlagValue | null
	/** When the read that gave `value` was sent. */
	valueSentAt: number
	/** The read in flight. */
	reading: FlagRead | null
	/** When the last read was sent; 0 before the first. */
	lastSentAt: number
}

const flag = isolateState<FlagState>(() => ({
	value: null,
	valueSentAt: 0,
	reading: null,
	lastSentAt: 0,
}))

type FlagRow = {
	token_id: string | null
	enabled: number
	rollout_percent: number | null
}

/**
 * The flag from its rows, or null (off for everyone) when the override rows
 * were cut short in a way that could have dropped an "off".
 */
function flagValueFromRows(rows: ReadonlyArray<FlagRow>): FlagValue | null {
	let global: FlagValue['global'] = null
	const overrides: Array<FlagRow> = []
	for (const row of rows) {
		if (row.token_id === null) {
			global = {
				enabled: row.enabled === 1,
				percent: row.rollout_percent ?? null,
			}
		} else {
			overrides.push(row)
		}
	}
	// "Off" rows sort first. With more rows than the cap, every "off" is
	// known only if the first row past the cap is an "on"; the "on" rows cut
	// off then follow the global row.
	if (
		overrides.length > maxFlagTokenOverrides &&
		overrides[maxFlagTokenOverrides]!.enabled !== 1
	) {
		console.warn('api-token-preflight-flag-overrides-over-cap')
		return null
	}
	const tokens = new Map<string, boolean>()
	for (const row of overrides) tokens.set(row.token_id!, row.enabled === 1)
	return { global, tokens }
}

/**
 * Read the flag for this isolate: its global row, and the tokens of the
 * people who hold a user override. One statement on the primary, started by
 * a request but never awaited by one. It has {@link flagReadDeadlineMs} to
 * answer; a read that fails or runs out of time turns the flag off.
 */
function refreshFlag(db: D1Database): Promise<void> {
	const state = flag.current
	const read: FlagRead = { sentAt: Date.now(), settled: null }
	state.lastSentAt = read.sentAt
	state.reading = read
	read.settled = (async () => {
		let value: FlagValue | null = null
		try {
			const result = await withDeadline(
				{
					label: 'd1.api_token_preflight_flag',
					timeoutMs: flagReadDeadlineMs,
				},
				() =>
					runOnD1Primary(() =>
						db
							.prepare(
								`SELECT NULL AS token_id, f.enabled AS enabled, f.rollout_percent AS rollout_percent
								 FROM feature_flags f
								 WHERE f.key = ?
								 UNION ALL
								 SELECT token_id, enabled, NULL FROM (
								   SELECT t.id AS token_id, o.enabled AS enabled
								   FROM feature_flag_user_overrides o
								   INNER JOIN users u ON u.id = o.user_id
								   INNER JOIN api_tokens t ON t.user_id = u.stable_user_id
								   WHERE o.flag_key = ?
								     AND t.revoked_at IS NULL
								     AND t.deleted_at IS NULL
								   ORDER BY o.enabled ASC
								   LIMIT ?
								 )`,
							)
							.bind(
								apiTokenOneBatchSigninFlagKey,
								apiTokenOneBatchSigninFlagKey,
								maxFlagTokenOverrides + 1,
							)
							.all<FlagRow>(),
					),
			)
			if (!Array.isArray(result?.results)) throw new Error('no rows')
			value = flagValueFromRows(result.results)
		} catch (error) {
			// A failed read means off. Permanent: a database created without
			// migrations (a test or preview database) has no flag tables; that is
			// not a failed read.
			if (!String(error).includes('no such table')) {
				console.warn('api-token-preflight-flag-read-failed', String(error))
			}
		}
		// A read given up on may still answer; only the one in flight counts.
		if (state.reading !== read) return
		state.reading = null
		state.value = value
		state.valueSentAt = read.sentAt
	})()
	return read.settled
}

/**
 * Whether this token's requests use the batch. A global row that is off
 * turns it off for everyone, user overrides included. Otherwise a user
 * override (matched through the person's tokens) wins, then the global
 * rollout percent, bucketed by token id. No global row and no override: off.
 *
 * Never waits. The answer comes from the last read that succeeded, and only
 * while that read was sent at most {@link flagMaxAgeMs} ago: before the
 * first read lands, after a failed read, and once the value is older than
 * that, the answer is off. So a request that starts more than
 * {@link flagMaxAgeMs} after the flag was turned off never uses the batch,
 * whatever happens to the reads in between. One read is in flight at a
 * time, started at most every {@link flagRefreshMs}.
 */
function preflightEnabled(input: {
	db: D1Database
	tokenId: string
	waitUntil: (promise: Promise<unknown>) => void
}) {
	const state = flag.current
	const now = Date.now()
	const since = (then: number) => {
		const elapsed = now - then
		// A clock that went backwards says nothing about age.
		return elapsed >= 0 ? elapsed : Number.POSITIVE_INFINITY
	}
	// The runtime can drop a read whose request already answered, and with it
	// the deadline timer: such a read is given up on here.
	if (state.reading && since(state.reading.sentAt) > flagReadDeadlineMs) {
		state.reading = null
		state.value = null
	}
	if (!state.reading && since(state.lastSentAt) >= flagRefreshMs) {
		input.waitUntil(refreshFlag(input.db))
	}
	const value = state.value
	if (!value || since(state.valueSentAt) > flagMaxAgeMs) return false
	if (value.global?.enabled === false) return false
	const override = value.tokens.get(input.tokenId)
	if (override !== undefined) return override
	if (!value.global) return false
	if (value.global.percent === null) return true
	return (
		fnv1a32(`${apiTokenOneBatchSigninFlagKey}:${input.tokenId}`) % 100 <
		value.global.percent
	)
}

type SentRead = Omit<PlannedRead, 'unused'>

type PreflightStatement = D1PreparedStatement & {
	readonly [preflightStatement]: {
		sql: string
		binds: Array<BoundValue> | null
		real: D1PreparedStatement
	}
}

const preflightStatement = Symbol('api-token-preflight-statement')

function statementInfo(statement: unknown) {
	return (statement as Partial<PreflightStatement> | null)?.[preflightStatement]
}

export type ApiTokenPreflight = {
	/** `env` with the database the checks before the operation must use. */
	env: Env
	/**
	 * End the preflight once every check has passed, before the operation
	 * runs: the statements the checks sent are remembered and from here the
	 * database forwards every call.
	 */
	finish: () => void
	/**
	 * End the preflight because a check refused the request (or could not
	 * decide): the token's remembered statements are forgotten, so the same
	 * bearer sent again gets no batch until a request of its own is allowed.
	 */
	refused: () => void
	/**
	 * Call before waiting on anything whose length the client chooses (the
	 * request body). From here every statement goes to D1, so a check that
	 * runs after the wait reads rows as fresh as with the flag off.
	 */
	readDirectly: () => void
}

/** `env` with `APP_DB` replaced, every other binding read through. */
function withDatabase(env: Env, db: D1Database): Env {
	return new Proxy(env, {
		get(target, property) {
			return property === 'APP_DB' ? db : Reflect.get(target, property)
		},
	})
}

/**
 * Start the preflight for a request, or return null when it does not apply:
 * the flag is off for this token, or the request does not carry a Kody API
 * token. With null the caller's code path is exactly today's.
 */
export function beginApiTokenPreflight(input: {
	request: Request
	url: URL
	env: Env
	waitUntil: (promise: Promise<unknown>) => void
	serverTiming?: Array<ServerTimingEntry>
}): ApiTokenPreflight | null {
	// A run on an execution context signs its request; it has no bearer.
	if (input.request.headers.has(ecpRunHeader)) return null
	const bearer = readBearerApiToken(input.request.headers.get('Authorization'))
	const parsed = bearer ? parseApiToken(bearer) : null
	const real = input.env.APP_DB
	if (!parsed || !bearer || !real) return null
	if (
		!preflightEnabled({
			db: real,
			tokenId: parsed.tokenId,
			waitUntil: input.waitUntil,
		})
	) {
		return null
	}

	const planKey = JSON.stringify([bearer, input.url.searchParams.get('org')])
	const plan = plans.get(planKey)
	const planned = plan?.reads ?? []

	// Answers by statement identity. A statement the plan lists twice is
	// answered twice; anything asked more often goes to D1.
	const answers = new Map<string, Array<number>>()
	planned.forEach((read, index) => {
		const key = readKey(read.sql, read.binds, read.clocks)
		const indexes = answers.get(key)
		if (indexes) indexes.push(index)
		else answers.set(key, [index])
	})
	const used = new Set<number>()
	const sent: Array<SentRead> = []
	let serving = true
	let interrupted = false
	let closed = false
	let batchFailed = false

	const startedAt = Date.now()
	const startedAtIso = new Date(startedAt).toISOString()
	let batch: Promise<Array<D1Result<unknown>> | null> | null = null
	if (planned.length > 0) {
		// Read from the primary, whatever the request reads from: a check that
		// asks the primary is then never answered with a replica's rows.
		batch = withDeadline(
			{ label: 'd1.api_token_preflight', timeoutMs: batchDeadlineMs },
			async () =>
				runOnD1Primary(() =>
					real.batch(
						planned.map((read) =>
							real
								.prepare(read.sql)
								.bind(
									...read.binds.map((value, index) =>
										read.clocks.includes(index) ? startedAtIso : value,
									),
								),
						),
					),
				),
		)
			.then((results) => {
				input.serverTiming?.push({
					name: 'preflight_batch',
					durationMs: Date.now() - startedAt,
				})
				if (!Array.isArray(results) || results.length !== planned.length) {
					throw new Error('unexpected batch result')
				}
				return results
			})
			.catch((error: unknown) => {
				// The checks then send every statement themselves, as today. What
				// they send says nothing about the remembered statements, which
				// stay as they are for the next request.
				console.warn('api-token-preflight-batch-failed', String(error))
				batchFailed = true
				return null
			})
	}

	/**
	 * Whether a check asking now may be answered from the batch and have its
	 * statement remembered. False for the rest of the request once it wrote,
	 * something started to read its body, or {@link answerWindowMs} passed.
	 */
	function live() {
		if (!serving || closed) return false
		const elapsed = Date.now() - startedAt
		if (input.request.bodyUsed || elapsed < 0 || elapsed > answerWindowMs) {
			stopAnswering()
			return false
		}
		return true
	}

	/** The batch's result for this statement, when it carried one. */
	async function answer(
		sql: string,
		binds: Array<BoundValue> | null,
	): Promise<D1Result<unknown> | null> {
		if (!live() || !batch || !binds) return null
		const indexes = answers.get(
			readKey(sql, binds, clockPositions(sql, binds, Date.now())),
		)
		const index = indexes?.[0]
		if (index === undefined) return null
		// The check's clock must be the batch's or a little after it.
		if (
			planned[index]!.clocks.some((position) => {
				const at = Date.parse(binds[position] as string)
				return at < startedAt || at > startedAt + clockSkewMs
			})
		) {
			return null
		}
		indexes!.shift()
		const results = await batch
		const result = results?.[index]
		if (!result || !Array.isArray(result.results)) return null
		// A write this request made while the batch was in flight could have
		// changed what a statement sent now would return. The time the batch
		// itself took does not count against the window: the check asked
		// inside it, and its own statement would have taken as long.
		if (!serving || closed) return null
		used.add(index)
		return result
	}

	function remember(sql: string, binds: Array<BoundValue> | null) {
		if (!live() || !binds) return
		if (sent.length >= maxStatementsPerPlan) return
		sent.push({ sql, binds, clocks: clockPositions(sql, binds, Date.now()) })
	}

	/**
	 * Every later statement of the request reads D1 directly and is not
	 * remembered. After a write: the batch was read before it, and a later
	 * read may depend on it. After the body or the window: the batch is older
	 * than the row the check would read itself.
	 */
	function stopAnswering() {
		serving = false
		interrupted = true
	}

	function wrap(
		statement: D1PreparedStatement,
		sql: string,
		binds: Array<BoundValue> | null,
	): D1PreparedStatement {
		const read = isReadSql(sql)
		const ahead = read && isPreflightRead(sql)
		const wrapped = {
			bind(...values: Array<unknown>) {
				return wrap(
					statement.bind(...values),
					sql,
					values.length <= maxBindsPerStatement && values.every(isBoundValue)
						? (values as Array<BoundValue>)
						: null,
				)
			},
			async first(column?: string) {
				if (!read) stopAnswering()
				if (column !== undefined) return statement.first(column)
				if (!ahead) return statement.first()
				const result = await answer(sql, binds)
				if (result) return result.results[0] ?? null
				remember(sql, binds)
				return statement.first()
			},
			async all() {
				if (!read) stopAnswering()
				if (!ahead) return statement.all()
				const result = await answer(sql, binds)
				if (result) return result
				remember(sql, binds)
				return statement.all()
			},
			run() {
				if (!read) stopAnswering()
				return statement.run()
			},
			raw(...args: Array<unknown>) {
				if (!read) stopAnswering()
				return (
					statement.raw as (...rawArgs: Array<unknown>) => Promise<unknown>
				)(...args)
			},
		} as unknown as PreflightStatement
		Object.defineProperty(wrapped, preflightStatement, {
			value: { sql, binds, real: statement },
		})
		return wrapped
	}

	const db = {
		prepare(sql: string) {
			const statement = real.prepare(sql)
			return closed ? statement : wrap(statement, sql, [])
		},
		async batch(statements: Array<D1PreparedStatement>) {
			const infos = statements.map(statementInfo)
			const forward = () =>
				real.batch(
					statements.map((statement, index) => infos[index]?.real ?? statement),
				)
			// A statement prepared elsewhere cannot be read here: assume a write.
			if (!infos.every((info) => info && isReadSql(info.sql))) {
				stopAnswering()
				return forward()
			}
			const reads = infos as Array<NonNullable<(typeof infos)[number]>>
			if (!reads.every((info) => isPreflightRead(info.sql))) return forward()
			// A batch the checks send is answered only as a whole.
			if (
				live() &&
				batch &&
				reads.every(
					(info) =>
						info.binds &&
						(answers.get(
							readKey(
								info.sql,
								info.binds,
								clockPositions(info.sql, info.binds, Date.now()),
							),
						)?.length ?? 0) > 0,
				)
			) {
				const results = await Promise.all(
					reads.map((info) => answer(info.sql, info.binds)),
				)
				if (results.every((result) => result !== null)) {
					return results as Array<D1Result<unknown>>
				}
			}
			for (const info of reads) remember(info.sql, info.binds)
			return forward()
		},
		exec(query: string) {
			stopAnswering()
			return real.exec(query)
		},
		dump: () => real.dump(),
		withSession(
			constraintOrBookmark?: D1SessionBookmark | D1SessionConstraint,
		) {
			// A session's statements are not seen here, so stop answering.
			stopAnswering()
			return real.withSession(constraintOrBookmark)
		},
	} as unknown as D1Database

	return {
		env: withDatabase(input.env, db),
		finish() {
			if (closed) return
			closed = true
			if (batchFailed) return
			plans.delete(planKey)
			if (plans.size >= maxPlans) {
				const oldest = plans.keys().next()
				if (!oldest.done) plans.delete(oldest.value)
			}
			plans.set(planKey, nextPlan({ plan, planned, used, sent, interrupted }))
		},
		refused() {
			if (closed) return
			closed = true
			plans.delete(planKey)
		},
		readDirectly: stopAnswering,
	}
}

/**
 * The statements to send ahead next time: every one the checks asked for
 * this time, plus planned ones they did not ask for (a write skips the
 * account read a read needs) until they have gone unasked for
 * {@link maxUnusedRequests} requests in a row.
 */
function nextPlan(input: {
	plan: Plan | undefined
	planned: ReadonlyArray<PlannedRead>
	used: ReadonlySet<number>
	sent: ReadonlyArray<SentRead>
	/** A write stopped the request's checks from being answered or recorded. */
	interrupted: boolean
}): Plan {
	const volatile = new Set(input.plan?.volatile)
	const changedOnce = new Set<string>()
	const reads: Array<PlannedRead> = []
	const sentSql = new Set(input.sent.map((read) => read.sql))
	input.planned.forEach((read, index) => {
		if (input.used.has(index)) {
			reads.push({ ...read, unused: 0 })
			return
		}
		if (sentSql.has(read.sql)) {
			// Asked for with other bound values. Once is a change (another
			// personal org); twice in a row is a value that always differs.
			if (input.plan?.changedOnce.has(read.sql)) volatile.add(read.sql)
			else changedOnce.add(read.sql)
			return
		}
		// After a write nothing says whether the checks would have asked.
		const unused = input.interrupted ? read.unused : read.unused + 1
		if (unused < maxUnusedRequests) reads.push({ ...read, unused })
	})
	for (const read of input.sent) {
		if (volatile.has(read.sql)) continue
		reads.push({ ...read, unused: 0 })
	}
	return {
		reads: reads.slice(0, maxStatementsPerPlan),
		volatile,
		changedOnce,
	}
}
