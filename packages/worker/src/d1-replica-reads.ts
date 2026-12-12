import { AsyncLocalStorage } from 'node:async_hooks'
import { fnv1a32 } from '@kody-internal/shared/fnv1a.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { timeD1RoundTrips } from '#worker/d1-round-trip-timing.ts'
import {
	buildD1ReplicaReadDataPoint,
	d1ReplicaRetryCallSite,
	d1ReplicaRetryCause,
	type D1ReplicaRetryReason,
} from '#worker/d1-replica-read-events.ts'
import {
	getRequestContext,
	shareRequestContext,
} from '#worker/request-context.ts'

/**
 * Feature flag for routing eligible `APP_DB` reads through D1 Sessions.
 * Browser requests start from a bookmark when available; eligible MCP
 * requests start on the primary and can use replicas for later reads.
 *
 * See `docs/contributing/performance/d1-timing-and-replica-reads.md` for
 * opt-in rules, `kody_d1` read-your-writes bookmarks, the MCP consistency
 * model, and primary retries, and `d1-replica-read-events.ts` for Analytics
 * Engine telemetry.
 */
export const d1ReplicaReadsFlagKey = 'd1-replica-reads'
const d1FreshReadCookieName = 'kody_d1'
const freshReadCookieSeconds = 60
/** Cookie value when the primary gave no bookmark: start on the primary. */
const noBookmark = '1'
// The cookie is the browser's to send, so only a bookmark's shape is trusted.
const bookmarkPattern = /^[0-9a-f]{8}(-[0-9a-f]{8}){2}-[0-9a-f]{32}$/i

function startFromCookie(value: string | undefined): D1SessionConstraint {
	if (value === undefined) return 'first-unconstrained'
	return bookmarkPattern.test(value)
		? (value as D1SessionConstraint)
		: 'first-primary'
}
const rolloutTtlMs = 30_000

export type D1ReplicaReadState = {
	/** Null: this request reads the primary. */
	start: D1SessionConstraint | null
	allowed: boolean
	/** The request wrote to the primary, so its response carries a bookmark. */
	wrote?: boolean
	session?: D1DatabaseSession
	/** Why the request must run again on the primary: a refused write or a failed read. */
	retry?: { reason: D1ReplicaRetryReason; detail: string; cause: string }
	responded?: boolean
	/** Telemetry, kept across a primary retry. */
	replicaRead?: boolean
	retried?: D1ReplicaRetryReason
	retriedCallSite?: string
	retriedCause?: string
	documentFailed?: boolean
	events?: AnalyticsEngineDataset
	colo?: string
}

type Rollout = { enabled: boolean; percent: number | null }
type RolloutCache = {
	value: Rollout
	/** When the latest read started; 0 before the first. */
	loadedAt: number
	loaded: boolean
	loading?: Promise<void>
}

const off: Rollout = { enabled: false, percent: null }
const rollouts = new WeakMap<object, RolloutCache>()
const realDatabases = new WeakMap<object, D1Database>()

/**
 * Read the flag's global row from the primary and keep it for this isolate.
 * Requests never wait on it: until the first read lands the flag is off, and
 * a change reaches an isolate within {@link rolloutTtlMs}.
 */
export function refreshD1ReplicaReadRollout(env: Env): Promise<void> {
	const real = realDatabases.get(env)
	if (!real) return Promise.resolve()
	const cache = rollouts.get(real) ?? {
		value: off,
		loadedAt: 0,
		loaded: false,
	}
	rollouts.set(real, cache)
	// Workers can drop a read whose request already answered; such a read
	// never settles, so one older than the interval is started again.
	if (cache.loading && Date.now() - cache.loadedAt <= rolloutTtlMs)
		return cache.loading
	cache.loadedAt = Date.now()
	// A read replaced after the interval may still settle, later than its
	// replacement; only the latest read sets the flag.
	const apply = (value: Rollout) => {
		if (cache.loading !== loading) return
		cache.value = value
		cache.loaded = true
	}
	const loading: Promise<void> = (async () => {
		// Let `cache.loading` be set before a result can arrive.
		await Promise.resolve()
		try {
			const row = await real
				.prepare(
					`SELECT enabled, rollout_percent FROM feature_flags WHERE key = ?`,
				)
				.bind(d1ReplicaReadsFlagKey)
				.first<{ enabled: number; rollout_percent: number | null }>()
			apply(
				row
					? { enabled: row.enabled === 1, percent: row.rollout_percent }
					: off,
			)
		} catch (error) {
			// A database that cannot answer the flag read keeps reading the primary.
			apply(off)
			// Permanent: a database without the flags table (a test or preview
			// database created without migrations) has no flag; that is not a
			// failed read.
			if (!String(error).includes('no such table: feature_flags'))
				console.warn('D1 replica read rollout was not read:', String(error))
		}
	})()
	cache.loading = loading
	return loading.then(() => {
		if (cache.loading === loading) cache.loading = undefined
	})
}

function currentRollout(env: Env) {
	const real = realDatabases.get(env)
	const cache = real && rollouts.get(real)
	if (!cache || Date.now() - cache.loadedAt > rolloutTtlMs) {
		// Deferred so the read outlives a response that finishes first.
		void deferWork('D1 replica read rollout was not read:', () =>
			refreshD1ReplicaReadRollout(env),
		)
	}
	return cache?.value ?? off
}

function readCookie(request: Request, name: string) {
	for (const part of (request.headers.get('cookie') ?? '').split(';')) {
		const separator = part.indexOf('=')
		if (separator < 0) continue
		if (part.slice(0, separator).trim() === name)
			return part.slice(separator + 1).trim()
	}
	return undefined
}

function inRollout(request: Request, rollout: Rollout) {
	if (!rollout.enabled) return false
	if (rollout.percent === null) return true
	// Sticky for a signed-in browser; a signed-out request is bucketed alone.
	const subject =
		readCookie(request, '__Host-kody_session') ??
		readCookie(request, 'kody_session') ??
		crypto.randomUUID()
	return fnv1a32(`${d1ReplicaReadsFlagKey}:${subject}`) % 100 < rollout.percent
}

function isRead(request: Request) {
	return request.method === 'GET' || request.method === 'HEAD'
}

/** Largest POST body kept in memory so the request can run again. */
const replayableBodyBytes = 64 * 1024

/** A POST whose declared body is small enough to replay on the primary. */
function isReplayablePost(request: Request) {
	if (request.method !== 'POST') return false
	const length = request.headers.get('content-length')
	if (length === null || !/^\d+$/.test(length)) return false
	return Number(length) <= replayableBodyBytes
}

/**
 * Which requests may read a replica once their code opts in:
 * - `page`: GET and HEAD documents.
 * - `server-function`: GET server functions, and POST server functions with
 *   a small body (kept for a rerun on the primary).
 * - `mcp`: `/mcp` POSTs with a small body. No cookie applies, so the
 *   session starts on the primary (see the MCP consistency model in
 *   `d1-timing-and-replica-reads.md`).
 */
export type D1ReplicaRequestClass = 'page' | 'server-function' | 'mcp'

function startFor(request: Request, requestClass: D1ReplicaRequestClass) {
	if (requestClass === 'mcp')
		return isReplayablePost(request) ? 'first-primary' : null
	if (
		isRead(request) ||
		(requestClass === 'server-function' && isReplayablePost(request))
	)
		return startFromCookie(readCookie(request, d1FreshReadCookieName))
	return null
}

/** Decide, before the request reads anything, how it may read `APP_DB`. */
export function beginD1ReplicaReads(
	request: Request,
	env: Env,
	requestClass: D1ReplicaRequestClass = 'page',
) {
	const context = getRequestContext(request)
	if (!context || !realDatabases.has(env)) return
	const rollout = currentRollout(env)
	const start = startFor(request, requestClass)
	const selected = start !== null && inRollout(request, rollout)
	context.d1ReplicaReads = {
		start: selected ? start : null,
		allowed: false,
		...(selected && env.WRANGLER_IS_LOCAL_DEV !== 'true'
			? {
					events: env.D1_REPLICA_READ_EVENTS,
					colo: (request as { cf?: { colo?: unknown } }).cf?.colo as
						| string
						| undefined,
				}
			: {}),
	}
}

/**
 * Opt the current request in. Call it only where a stale read cannot decide
 * what gets written: a page with no server handler of its own, a GET server
 * function, a POST server function that only reads, or a read-only MCP call.
 * Token links, OAuth callbacks, and webhooks never call it. A request that
 * already wrote keeps reading the primary, so it sees its own write.
 */
export function allowReplicaReads(request?: Request) {
	const state = getRequestContext(request)?.d1ReplicaReads
	if (state?.start && !state.wrote) state.allowed = true
}

/** Call before the request reads APP_DB when the loader intentionally writes. */
export function pinD1ReadsToPrimary() {
	const state = getRequestContext()?.d1ReplicaReads
	if (!state) return
	state.start = null
	state.allowed = false
}

/** Compare before issuing SQL so a no-op sync does not rerun the view on primary. */
export async function writeD1OnViewIfChanged<
	Value extends string | boolean,
	Result,
>(current: Value, next: Value, write: (next: Value) => Promise<Result>) {
	if (current !== next) return write(next)
}

type StatementMethod = 'first' | 'all' | 'run' | 'raw'
type RoutedStatement = {
	primary: D1PreparedStatement
	sql: string
	values: Array<unknown> | undefined
}
const routedStatements = new WeakMap<object, RoutedStatement>()

const primaryScope = new AsyncLocalStorage<true>()
const metadataReplicaScope = new AsyncLocalStorage<{
	db: D1Database
	start: D1SessionConstraint
	session?: D1DatabaseSession
	failed?: boolean
}>()

/** Runtime app dispatch is not replayable. Only explicitly marked metadata can use a session. */
export function runWithD1MetadataReplicaReads<Result>(
	request: Request,
	env: Env,
	work: () => Result,
): Result {
	installD1ReplicaReads(env)
	const db = realDatabases.get(env)
	if (
		!db ||
		typeof db.withSession !== 'function' ||
		!inRollout(request, currentRollout(env))
	) {
		return work()
	}
	return metadataReplicaScope.run(
		{ db, start: startFromCookie(readCookie(request, d1FreshReadCookieName)) },
		work,
	)
}

/** For cacheable metadata only, not authorization, consent, or revocation. */
export async function readD1Metadata<Result>(
	db: D1Database,
	read: (db: Pick<D1Database, 'prepare'>) => Promise<Result>,
) {
	const scope = metadataReplicaScope.getStore()
	if (
		scope &&
		!scope.failed &&
		!primaryScope.getStore() &&
		scope.db === (installedDatabases.get(db) ?? db)
	) {
		try {
			scope.session ??= scope.db.withSession(scope.start)
			return await read(scope.session)
		} catch (error) {
			scope.failed = true
			console.warn('Runtime D1 metadata read retried on primary:', error)
		}
	}
	return runOnD1Primary(() => read(db))
}

/**
 * Run `work` against the primary whatever the request reads from. Only for
 * a write no replica read decides: telemetry, or a check-and-record whose
 * outcome the primary statement decides by itself (a rate-limit slot, a
 * write-once stamp). It does not make the request run again.
 */
export function runOnD1Primary<Result>(work: () => Result): Result {
	return primaryScope.run(true, work)
}

/**
 * Whether a read issued now goes to the request's replica session. Reads
 * that must see the latest write (a sign-out revocation) check this and run
 * on the primary with {@link runOnD1Primary}.
 */
export function readsD1Replica() {
	const state = getRequestContext()?.d1ReplicaReads
	return Boolean(state?.allowed && state.start && !primaryScope.getStore())
}

class D1ReplicaReadWriteError extends Error {
	constructor() {
		super('A request reading a D1 replica wrote; retrying it on the primary.')
	}
}

/** Anything not plainly a read is treated as a write. */
function isReadStatement(sql: string | undefined) {
	if (!sql) return false
	if (/^\s*(SELECT|EXPLAIN)\b/i.test(sql)) return true
	return (
		/^\s*WITH\b/i.test(sql) && !/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)
	)
}

/**
 * The session this call reads from, or undefined for the primary. Throws
 * when a write would follow a replica read in a request that can still be
 * run again.
 */
function requestSession(real: D1Database, sqls: Array<string | undefined>) {
	const state = getRequestContext()?.d1ReplicaReads
	if (!state || primaryScope.getStore()) return undefined
	const write = sqls.find((sql) => !isReadStatement(sql))
	const reads = sqls.length > 0 && write === undefined
	if (!state.allowed || !state.start) {
		if (!reads) state.wrote = true
		return undefined
	}
	if (reads) {
		// One session per request, whichever copy of the binding asks first.
		state.session ??= real.withSession(state.start)
		state.replicaRead = true
		return state.session
	}
	// From the first write on, the request reads and writes the primary.
	state.allowed = false
	state.wrote = true
	if (!state.session) return undefined
	const statement = (write ?? 'exec').trim().slice(0, 80)
	if (!state.responded) {
		state.retry = {
			reason: 'write',
			detail: `wrote (${statement})`,
			cause: d1ReplicaRetryCause('write', statement),
		}
		throw new D1ReplicaReadWriteError()
	}
	console.warn('D1 write after a replica read was not retried:', statement)
	return undefined
}

/**
 * Run a call on the request's replica session, or on the primary. When a
 * session read fails before the response is returned, the whole request runs
 * again on the primary, so its permission checks and its data come from the
 * same copy and an unavailable replica does not fail the page.
 */
async function readWithPrimaryRetry<Result>(
	real: D1Database,
	sqls: Array<string | undefined>,
	run: (session: D1DatabaseSession | undefined) => Promise<Result>,
) {
	const session = requestSession(real, sqls)
	if (!session) return run(undefined)
	try {
		return await run(session)
	} catch (error) {
		const state = getRequestContext()?.d1ReplicaReads
		if (state && !state.responded) {
			state.allowed = false
			state.retry = {
				reason: 'read_failed',
				detail: `a read failed (${String(error).slice(0, 200)})`,
				cause: d1ReplicaRetryCause('read_failed', String(error)),
			}
		}
		throw error
	}
}

function statementFor(
	session: D1DatabaseSession | undefined,
	statement: D1PreparedStatement,
) {
	const routed = routedStatements.get(statement)
	if (!routed) return statement
	if (!session) return routed.primary
	const prepared = session.prepare(routed.sql)
	return routed.values ? prepared.bind(...routed.values) : prepared
}

function routeStatement(real: D1Database, routed: RoutedStatement) {
	const call =
		(method: StatementMethod) =>
		(...args: Array<unknown>) =>
			readWithPrimaryRetry(real, [routed.sql], (session) =>
				(
					statementFor(session, statement)[method] as (
						...methodArgs: Array<unknown>
					) => Promise<unknown>
				)(...args),
			)
	const statement = {
		bind: (...values: Array<unknown>) =>
			routeStatement(real, {
				primary: routed.primary.bind(...values),
				sql: routed.sql,
				values,
			}),
		first: call('first'),
		all: call('all'),
		run: call('run'),
		raw: call('raw'),
	} as unknown as D1PreparedStatement
	routedStatements.set(statement, routed)
	return statement
}

/**
 * A `D1Database` that sends each call to the current request's replica
 * session when the request opted in, and to `real` otherwise.
 */
function routeD1ReplicaReads(real: D1Database): D1Database {
	return {
		prepare: (sql: string) =>
			routeStatement(real, {
				primary: real.prepare(sql),
				sql,
				values: undefined,
			}),
		batch: (statements: Array<D1PreparedStatement>) =>
			readWithPrimaryRetry(
				real,
				statements.map((statement) => routedStatements.get(statement)?.sql),
				(session) =>
					(session ?? real).batch(
						statements.map((statement) => statementFor(session, statement)),
					),
			),
		exec: async (query: string) => {
			requestSession(real, [])
			return real.exec(query)
		},
		dump: () => real.dump(),
		withSession: (
			constraintOrBookmark?: D1SessionBookmark | D1SessionConstraint,
		) => real.withSession(constraintOrBookmark),
	} as unknown as D1Database
}

const installedEnvs = new WeakSet<object>()
/** Each installed database, by the wrapper that replaced it. */
const installedDatabases = new WeakMap<object, D1Database>()
/** The wrapper installed for each database. */
const installedWrappers = new WeakMap<object, D1Database>()

/**
 * Route and time `APP_DB` for every request this Worker env serves. Replaces
 * the binding in place, once per database: the runtime can hand each request
 * a new env object over the same bindings, and wrapping an already wrapped
 * database again would add a layer per request.
 */
export function installD1ReplicaReads(env: Env | undefined) {
	if (!env || typeof env !== 'object') return
	try {
		if (installedEnvs.has(env)) return
		installedEnvs.add(env)
		if (!env.APP_DB) return
		const installed = installedDatabases.get(env.APP_DB)
		if (installed) {
			realDatabases.set(env, installed)
			return
		}
		const real = env.APP_DB
		let wrapped = installedWrappers.get(real)
		if (!wrapped) {
			wrapped = timeD1RoundTrips(routeD1ReplicaReads(real))
			installedWrappers.set(real, wrapped)
			installedDatabases.set(wrapped, real)
		}
		realDatabases.set(env, real)
		env.APP_DB = wrapped
	} catch (error) {
		console.warn('D1 replica reads are not installed:', String(error))
	}
}

/**
 * The cookie the response of a request that wrote carries while the flag is
 * on: the primary's bookmark after the request's writes, so the browser's
 * next replica reads are at least that fresh. A GET that wrote counts too:
 * a sign-in callback creates the session its redirect target reads.
 */
export async function d1FreshReadSetCookie(
	request: Request,
	env: Env,
): Promise<string | undefined> {
	const state = getRequestContext(request)?.d1ReplicaReads
	const real = realDatabases.get(env)
	if (!state || !real) return undefined
	// A POST that opted in and read a replica without writing has nothing
	// to bookmark; any other POST may have written outside this binding.
	if (!state.wrote && (isRead(request) || state.replicaRead)) return undefined
	// On a new Worker instance the flag may not have loaded yet, and the next
	// page load could already read a replica, so an unknown flag counts as on.
	// Never wait for the flag: its read may not settle.
	const cache = rollouts.get(real)
	if (cache?.loaded && !cache.value.enabled) return undefined
	let value = noBookmark
	try {
		const session = timeD1RoundTrips(real).withSession('first-primary')
		await session.prepare('SELECT 1').run()
		const bookmark = session.getBookmark()
		if (bookmark && bookmarkPattern.test(bookmark)) value = bookmark
	} catch (error) {
		// Without a bookmark the browser's next reads start on the primary.
		console.warn('D1 bookmark was not taken:', String(error))
	}
	const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : ''
	return `${d1FreshReadCookieName}=${value}; Path=/; Max-Age=${freshReadCookieSeconds}; HttpOnly; SameSite=Lax${secure}`
}

function takePrimaryRetry(request: Request) {
	const context = getRequestContext(request)
	const state = context?.d1ReplicaReads
	if (!context || !state?.retry) return false
	console.warn(
		`D1 replica read retried on the primary: ${request.method} ${new URL(request.url).pathname} ${state.retry.detail}`,
	)
	state.retried = state.retry.reason
	state.retriedCallSite = d1ReplicaRetryCallSite(
		request.method,
		new URL(request.url).pathname,
	)
	state.retriedCause = state.retry.cause
	state.retry = undefined
	// A document error from the discarded replica render never reached the user.
	state.documentFailed = false
	state.start = null
	state.session = undefined
	// Everything memoized so far may have come from the replica.
	context.memo.clear()
	context.serverTiming.push({ name: 'd1-primary-retry', durationMs: 0 })
	return true
}

/**
 * Render a request, rerunning it on the primary if it tried to write after
 * reading a replica or if a replica read failed, then record replica-read
 * telemetry. A selected POST is cloned before the first render, so the rerun
 * gets the same body; the first render never ran the refused write.
 */
export async function renderWithReplicaReads(
	request: Request,
	render: (attempt: Request) => Promise<Response>,
): Promise<Response> {
	let status = 500
	try {
		const state = getRequestContext(request)?.d1ReplicaReads
		const replay =
			state?.start && !isRead(request) ? (request.clone() as Request) : null
		const response = await renderWithPrimaryRetry(
			request,
			() => render(request),
			() => {
				// Request-keyed caches such as auth must start fresh on replay.
				const attempt = replay ?? (request.clone() as Request)
				shareRequestContext(request, attempt)
				return render(attempt)
			},
		)
		status = response.status
		return response
	} finally {
		recordD1ReplicaRead(request, status)
	}
}

/** One countable point per request that read a replica, see `d1-replica-read-events.ts`. */
function recordD1ReplicaRead(request: Request, status: number) {
	const state = getRequestContext(request)?.d1ReplicaReads
	if (!state?.replicaRead || !state.events) return
	try {
		state.events.writeDataPoint(
			buildD1ReplicaReadDataPoint({
				retry: state.retried,
				status,
				documentFailed: state.documentFailed === true,
				colo: state.colo,
				callSite: state.retriedCallSite,
				cause: state.retriedCause,
			}),
		)
	} catch (error) {
		console.warn('d1-replica-read-analytics-failed', error)
	}
}

/**
 * Read a response that still reads `APP_DB` while its body streams (an MCP
 * SSE reply runs its tool after the headers) to the end before returning it,
 * so a failed replica read or a refused write can still rerun the request.
 * Responses of requests that read the primary pass through.
 */
export async function settleReplicaReadResponse(
	response: Response,
): Promise<Response> {
	const state = getRequestContext()?.d1ReplicaReads
	if (!state?.allowed || !response.body) return response
	const body = await response.arrayBuffer()
	return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	})
}

async function renderWithPrimaryRetry(
	request: Request,
	render: () => Promise<Response>,
	rerender: () => Promise<Response>,
): Promise<Response> {
	let response: Response
	try {
		response = await render()
	} catch (error) {
		if (!takePrimaryRetry(request)) throw error
		return rerender()
	}
	if (takePrimaryRetry(request)) {
		// Cancel discards the stale render; the retry below answers.
		void response.body?.cancel().catch(() => {})
		return rerender()
	}
	const state = getRequestContext(request)?.d1ReplicaReads
	if (state) state.responded = true
	return response
}
