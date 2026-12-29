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
 *    values) the unchanged checks sent on the last request with this bearer
 *    and `?org=` that reached its operation;
 * 2. sends those statements in one `batch` when the next request with the
 *    same bearer and `?org=` arrives;
 * 3. hands the unchanged checks a database that answers a statement from
 *    that batch when its SQL text and bound values are identical, and sends
 *    anything else to D1 as before.
 *
 * What is remembered is only which questions to ask, never a row and never
 * the bearer: see {@link Plan} for exactly what is kept and for how long.
 * Every answer a check sees was read from D1 during the request that uses
 * it, and the code that decides on it is the code that runs with the flag
 * off. A revoked token, a removed member, a changed grant or a suspended
 * account changes the rows the batch returns, and so the decision, on the
 * next request.
 *
 * Freshness. The batch reads every row as the request starts, where the
 * one-by-one checks read each row when they reach it. So a check decides on
 * a row read up to {@link answerWindowMs} before it, where the one-by-one
 * check decides on a row read one database wait before it. A change
 * committed after the batch read its row (a deletion marker, a revoked
 * token) and before the check runs is not seen by that request, which is
 * already under way; the next request sees it. A check is answered from the
 * batch only while all of these hold, and otherwise reads D1:
 *
 * - at most {@link answerWindowMs} have passed since the batch was sent,
 *   both when the check asks and when the batch's rows reach it, so no
 *   answer is older than that;
 * - nothing has started to read the request body, the one wait whose length
 *   the client chooses, so a check that runs after the body reads D1 exactly
 *   as it does with the flag off;
 * - the request has not written, opened a session or sent a statement this
 *   module cannot read.
 *
 * When the guess is wrong (another org, a rotated token, a changed personal
 * org), the checks ask for statements the batch did not carry and those go
 * to D1 one by one, as today. When the batch fails or has not answered
 * within {@link answerWindowMs}, every statement does, and the bearer's
 * next requests send no batch for a while: see {@link batchBackoffMs}.
 * A request that ends before its operation starts (a check or a gate refused
 * it) forgets the statements of its bearer and `?org=`, and a request that
 * overlapped it cannot put them back, so a refused bearer sent again gets no
 * batch. Nothing here can turn a refusal into an allow: it has no decision
 * to make.
 */
import {
	parseApiToken,
	readBearerApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import { ecpRunHeader } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToBase64Url } from '@kody-internal/shared/base64.ts'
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
	'chat_sections',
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
/**
 * How long after the batch was sent a check may still be answered from it,
 * and so how old a row a check decides on can be. The limit holds twice:
 * when the check asks, and again when the batch's rows reach it. It is also
 * the batch's deadline: a batch that has not answered by then answers
 * nothing, and no check waits for it longer.
 *
 * Measured on a team member read and an owner read with 40 ms per database
 * wait, every check used its row 40 to 43 ms after the batch was sent: one
 * wait, then under 3 ms for all the checks. 250 ms covers a wait six times
 * that long. A request that takes longer (a slow batch, a slow budget gate)
 * reads D1.
 */
const answerWindowMs = 250
/**
 * After a batch that failed or did not answer within {@link answerWindowMs},
 * the requests of that bearer and `?org=` send no batch for this long, then
 * one is tried again. Each failure in a row doubles the wait, up to
 * {@link batchBackoffMaxMs}; a batch that answers in time ends it.
 */
const batchBackoffMs = 60_000
const batchBackoffMaxMs = 15 * 60_000
/**
 * Remembered statements are dropped this long after the last request that
 * saved them. They are never sent once they are older.
 */
const planMaxIdleMs = 10 * 60_000
/** How often the statements past {@link planMaxIdleMs} are swept out. */
const planSweepMs = 60_000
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

/**
 * Everything kept between requests for one bearer and `?org=`: the read
 * statements to send ahead (SQL text and bound values: the token id, person
 * and org ids, the `?org=` slug, the time of a check) and when they were
 * saved. No row a
 * statement returned is kept, and neither is the bearer or its secret: the
 * entry is filed under {@link planKeyOf}, the token's public id and a
 * SHA-256 digest. It also holds until when no batch is sent after one failed.
 *
 * An entry is dropped when a request with that bearer and `?org=` ends
 * before its operation, {@link planMaxIdleMs} after the last request that
 * saved it, when the flag is read as off (for everyone: every entry; for one
 * token: that token's entries on its next request), when
 * {@link maxPlans} newer entries exist, and with the isolate.
 */
type Plan = {
	reads: Array<PlannedRead>
	/**
	 * SQL texts whose bound values differed between two requests in a row (a
	 * timestamp, say). Sending them ahead can never match, so they are not.
	 */
	volatile: Set<string>
	/** SQL texts seen once with changed bound values. */
	changedOnce: Set<string>
	/** When the request that saved it started its operation. */
	savedAt: number
	/** No batch is sent before this time; 0 when none has failed. */
	retryAt: number
	/** The wait that set `retryAt`; 0 once a batch has answered in time. */
	backoffMs: number
}

const plans = isolateCollection(new Map<string, Plan>())
/**
 * Dropped entries, by key: the {@link planTurns} turn of the drop. A request
 * that began before its key was dropped does not save.
 */
const droppedPlans = isolateCollection(new Map<string, number>())
const planTurns = isolateState(() => ({
	/** Counts every request begun and every drop, in order. */
	turn: 0,
	/**
	 * Requests begun before this turn do not save: set by a drop of every
	 * entry, by a drop that is no longer on record, and by every flag read
	 * that lands.
	 */
	saveFloor: 0,
	sweptAt: 0,
}))

const utf8 = new TextEncoder()

/**
 * What an entry is filed under: the token's id (public: it is the part of
 * the bearer before the secret) and a SHA-256 digest of the whole bearer and
 * `?org=`. The digest cannot be turned back into the bearer, and a bearer
 * with another secret has another digest.
 */
function planKeyOf(tokenId: string, bearer: string, org: string | null) {
	const digest = sha256(utf8.encode(JSON.stringify([bearer, org])))
	return `${tokenId}\n${bytesToBase64Url(digest)}`
}

/** Drop one entry so that no request already under way can save it again. */
function dropPlan(key: string) {
	const turns = planTurns.current
	plans.delete(key)
	droppedPlans.delete(key)
	if (droppedPlans.size >= maxPlans) {
		const oldest = droppedPlans.entries().next()
		if (!oldest.done) {
			droppedPlans.delete(oldest.value[0])
			// Its drop is no longer on record, so nothing begun before it saves.
			turns.saveFloor = Math.max(turns.saveFloor, oldest.value[1])
		}
	}
	droppedPlans.set(key, ++turns.turn)
}

/** Drop every entry, and every save of a request already under way. */
function dropEveryPlan() {
	const turns = planTurns.current
	plans.clear()
	droppedPlans.clear()
	turns.saveFloor = ++turns.turn
}

/** Drop the entries of one token, whatever `?org=` they were saved for. */
function dropPlansOfToken(tokenId: string) {
	if (plans.size === 0) return
	const prefix = `${tokenId}\n`
	let keys: Array<string> | null = null
	for (const key of plans.keys()) {
		if (key.startsWith(prefix)) (keys ??= []).push(key)
	}
	for (const key of keys ?? []) dropPlan(key)
}

function planExpired(plan: Plan, now: number) {
	const idle = now - plan.savedAt
	// A clock that went backwards says nothing about age.
	return idle < 0 || idle > planMaxIdleMs
}

/** Sweep out entries past {@link planMaxIdleMs}, every {@link planSweepMs}. */
function sweepPlans(now: number) {
	const turns = planTurns.current
	const since = now - turns.sweptAt
	if (since >= 0 && since < planSweepMs) return
	turns.sweptAt = now
	for (const [key, plan] of plans) {
		if (planExpired(plan, now)) plans.delete(key)
	}
}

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

/** A failed read, a global row that is off, or no row and no "on" override. */
function offForEveryone(value: FlagValue | null) {
	if (!value || value.global?.enabled === false) return true
	if (value.global) return false
	for (const enabled of value.tokens.values()) if (enabled) return false
	return true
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
		if (offForEveryone(value)) dropEveryPlan()
		// The read may have turned the flag off for some tokens. A request of
		// such a token that is under way saves nothing, whether or not
		// statements were stored for it.
		else planTurns.current.saveFloor = ++planTurns.current.turn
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
 *
 * `off` is what a read said; `unknown` is no read to go by. Both mean no
 * batch. A read that says off for everyone drops every remembered statement
 * as it lands, and so does a read given up on.
 */
function preflightFlag(input: {
	db: D1Database
	tokenId: string
	waitUntil: (promise: Promise<unknown>) => void
}): 'on' | 'off' | 'unknown' {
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
		dropEveryPlan()
	}
	if (!state.reading && since(state.lastSentAt) >= flagRefreshMs) {
		input.waitUntil(refreshFlag(input.db))
	}
	const value = state.value
	if (!value || since(state.valueSentAt) > flagMaxAgeMs) return 'unknown'
	const on = (enabled: boolean) => (enabled ? 'on' : 'off')
	if (value.global?.enabled === false) return 'off'
	const override = value.tokens.get(input.tokenId)
	if (override !== undefined) return on(override)
	if (!value.global) return 'off'
	if (value.global.percent === null) return 'on'
	return on(
		fnv1a32(`${apiTokenOneBatchSigninFlagKey}:${input.tokenId}`) % 100 <
			value.global.percent,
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
	 * End the preflight as the operation starts, once every check and gate
	 * has passed: the statements the checks sent are remembered and from here
	 * the database forwards every call. Nothing is remembered when a request
	 * with this bearer and `?org=` was refused since this one began.
	 */
	finish: () => void
	/**
	 * End the preflight because the request ended before its operation (a
	 * check or gate refused it, or could not decide): the remembered
	 * statements of this bearer and `?org=` are forgotten, so the same bearer
	 * sent again gets no batch until a request of its own reaches its
	 * operation. Does nothing after {@link finish}.
	 */
	refused: () => void
	/**
	 * Call before waiting on anything whose length the client chooses (the
	 * request body). From here every statement goes to D1, so a check that
	 * runs after the wait reads rows as fresh as with the flag off.
	 */
	readDirectly: () => void
	/**
	 * Call before handing the request to a gate that reads the env's own
	 * database (a write lease, the streamed gateway call), which then calls
	 * {@link finish} or lets the request fail. As {@link readDirectly}, and
	 * the checks that follow are not seen here.
	 */
	handOver: () => void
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
	const flagged = preflightFlag({
		db: real,
		tokenId: parsed.tokenId,
		waitUntil: input.waitUntil,
	})
	if (flagged !== 'on') {
		if (flagged === 'off') dropPlansOfToken(parsed.tokenId)
		return null
	}

	const startedAt = Date.now()
	sweepPlans(startedAt)
	const planKey = planKeyOf(
		parsed.tokenId,
		bearer,
		input.url.searchParams.get('org'),
	)
	const beganAt = ++planTurns.current.turn
	let plan = plans.get(planKey)
	if (plan && planExpired(plan, startedAt)) {
		plans.delete(planKey)
		plan = undefined
	}
	// After a failed batch none is sent until `retryAt`: the checks read D1
	// and the statements they send are saved, as on a first request. A clock
	// that went backwards cannot stretch the wait.
	const untilRetry = plan ? plan.retryAt - startedAt : 0
	const planned =
		plan && !(untilRetry > 0 && untilRetry <= batchBackoffMaxMs)
			? plan.reads
			: []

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
	/** Planned statements a check sent itself once the answers had stopped. */
	const askedDirectly = new Set<string>()
	let handedOver = false
	let closed = false
	let batchFailed = false

	/** Record on the stored entry whether this request's batch answered in time. */
	function batchSettled(inTime: boolean) {
		const stored = plans.get(planKey)
		// A failure recorded since this request began already counts for it.
		if (!stored || stored.retryAt > startedAt) return
		if (inTime) {
			stored.backoffMs = 0
			return
		}
		stored.backoffMs = Math.min(
			batchBackoffMaxMs,
			Math.max(batchBackoffMs, stored.backoffMs * 2),
		)
		stored.retryAt = Date.now() + stored.backoffMs
	}

	const startedAtIso = new Date(startedAt).toISOString()
	let batch: Promise<Array<D1Result<unknown>> | null> | null = null
	if (planned.length > 0) {
		// Read from the primary, whatever the request reads from: a check that
		// asks the primary is then never answered with a replica's rows.
		batch = withDeadline(
			{ label: 'd1.api_token_preflight', timeoutMs: answerWindowMs },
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
				if (
					!Array.isArray(results) ||
					results.length !== planned.length ||
					!results.every((result) => Array.isArray(result?.results))
				) {
					throw new Error('unexpected batch result')
				}
				const elapsed = Date.now() - startedAt
				if (elapsed < 0 || elapsed > answerWindowMs) {
					throw new Error('batch answered after the answer window')
				}
				batchSettled(true)
				return results
			})
			.catch((error: unknown) => {
				// The checks then send every statement themselves, as today. What
				// they send says nothing about the remembered statements, which
				// stay as they are; no batch is sent for them until `retryAt`.
				console.warn('api-token-preflight-batch-failed', String(error))
				batchFailed = true
				batchSettled(false)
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
		// Asked again now that the rows are here. A write this request made
		// while the batch was in flight could have changed what a statement
		// sent now would return, and a batch that landed after the window
		// holds rows older than the window allows.
		if (!live()) return null
		used.add(index)
		return result
	}

	function remember(sql: string, binds: Array<BoundValue> | null) {
		if (!binds || closed) return
		if (!live()) {
			// Still asked for, so still worth sending ahead next time.
			const key = readKey(sql, binds, clockPositions(sql, binds, Date.now()))
			if (answers.has(key)) askedDirectly.add(key)
			return
		}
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
			// Dropped since this request began (a refusal, the flag read as
			// off): what this request learned is not put back.
			const turns = planTurns.current
			if (
				beganAt < turns.saveFloor ||
				(droppedPlans.get(planKey) ?? 0) > beganAt
			) {
				return
			}
			const stored = plans.get(planKey)
			plans.delete(planKey)
			if (plans.size >= maxPlans) {
				const oldest = plans.keys().next()
				if (!oldest.done) plans.delete(oldest.value)
			}
			plans.set(planKey, {
				...nextPlan({
					plan,
					planned,
					used,
					sent,
					askedDirectly,
					handedOver,
				}),
				savedAt: Date.now(),
				retryAt: stored?.retryAt ?? 0,
				backoffMs: stored?.backoffMs ?? 0,
			})
		},
		refused() {
			if (closed) return
			closed = true
			dropPlan(planKey)
		},
		readDirectly: stopAnswering,
		handOver() {
			stopAnswering()
			handedOver = true
		},
	}
}

/**
 * The statements to send ahead next time: every one the checks asked for
 * this time, answered from the batch or sent by the check itself, plus
 * planned ones they did not ask for until they have gone unasked for
 * {@link maxUnusedRequests} requests in a row. A request handed over to a
 * gate this module does not see (a write skips the account read a read
 * needs) does not count towards those.
 */
function nextPlan(input: {
	plan: Plan | undefined
	planned: ReadonlyArray<PlannedRead>
	used: ReadonlySet<number>
	sent: ReadonlyArray<SentRead>
	/** Keys of planned statements a check sent itself after the answers stopped. */
	askedDirectly: ReadonlySet<string>
	/** The request's last checks ran where this module does not see them. */
	handedOver: boolean
}): Pick<Plan, 'reads' | 'volatile' | 'changedOnce'> {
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
		if (input.askedDirectly.has(readKey(read.sql, read.binds, read.clocks))) {
			reads.push({ ...read, unused: 0 })
			return
		}
		// Checks that ran out of sight may have asked for it.
		const unused = input.handedOver ? read.unused : read.unused + 1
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
