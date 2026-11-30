// effect-edge: D1Database methods and deferred waitUntil callbacks require Promises
import * as Duration from 'effect/Duration'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Result from 'effect/Result'
import * as Exit from 'effect/Exit'
import { AsyncLocalStorage } from 'node:async_hooks'
import { fnv1a32 } from '@kody-internal/shared/fnv1a.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { timeD1RoundTrips } from '#worker/d1-round-trip-timing.ts'
import {
	buildD1ReplicaReadDataPoint,
	type D1ReplicaRetryReason,
} from '#worker/d1-replica-read-events.ts'
import { getRequestContext } from '#worker/request-context.ts'

/**
 * Feature flag that lets browser GET/HEAD page loads and GET server functions
 * read `APP_DB` from the nearest D1 read replica.
 *
 * See `docs/contributing/app-performance.md` ("Replica reads") for opt-in
 * rules, `kody_d1` read-your-writes bookmarks, and primary retries, and
 * `d1-replica-read-events.ts` for Analytics Engine telemetry.
 */
export const d1ReplicaReadsFlagKey = 'd1-replica-reads'
export const d1FreshReadCookieName = 'kody_d1'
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
	retry?: { reason: D1ReplicaRetryReason; detail: string }
	responded?: boolean
	/** Telemetry, kept across a primary retry. */
	replicaRead?: boolean
	retried?: D1ReplicaRetryReason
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
	loading?: Promise<Rollout>
}

const off: Rollout = { enabled: false, percent: null }
const rollouts = new WeakMap<object, RolloutCache>()
const realDatabases = new WeakMap<object, D1Database>()

function promiseWithResolvers<A>() {
	return (
		Promise as PromiseConstructor & {
			withResolvers<T>(): {
				promise: Promise<T>
				resolve: (value: T) => void
				reject: (reason: unknown) => void
			}
		}
	).withResolvers<A>()
}

/**
 * Read the flag's global row from the primary and keep it for this isolate.
 * Requests never wait on it: until the first read lands the flag is off, and
 * a change reaches an isolate within {@link rolloutTtlMs}.
 */
export const refreshD1ReplicaReadRollout = Effect.fn(
	'd1ReplicaReads.refreshRollout',
)(function* (env: Env) {
	const real = realDatabases.get(env)
	if (!real) return
	const cache: RolloutCache = rollouts.get(real) ?? {
		value: off,
		loadedAt: 0,
		loaded: false,
	}
	rollouts.set(real, cache)
	const now = yield* Clock.currentTimeMillis
	if (cache.loading != null && now - cache.loadedAt <= rolloutTtlMs)
		return yield* outbound(
			'd1ReplicaReads.waitForRollout',
			() => cache.loading!,
			{ timeout: Duration.infinity },
		)
	cache.loadedAt = now
	const pending = promiseWithResolvers<Rollout>()
	cache.loading = pending.promise
	void pending.promise.catch(() => undefined)
	const loading = outbound(
		'd1ReplicaReads.readRollout',
		() =>
			real
				.prepare(
					'SELECT enabled, rollout_percent FROM feature_flags WHERE key = ?',
				)
				.bind(d1ReplicaReadsFlagKey)
				.first<{ enabled: number; rollout_percent: number | null }>(),
		{ timeout: Duration.infinity },
	).pipe(
		Effect.mapError(outboundCause),
		Effect.map((row) =>
			row ? { enabled: row.enabled === 1, percent: row.rollout_percent } : off,
		),
		Effect.catch((error) =>
			Effect.sync(() => {
				if (!String(error).includes('no such table: feature_flags'))
					console.warn('D1 replica read rollout was not read:', String(error))
				return off
			}),
		),
	)
	yield* loading.pipe(
		Effect.tap((value) =>
			Effect.sync(() => {
				if (cache.loading !== pending.promise) return
				cache.value = value
				cache.loaded = true
			}),
		),
		Effect.onExit((exit) =>
			Effect.sync(() => {
				if (cache.loading === pending.promise) cache.loading = undefined
				if (Exit.isSuccess(exit)) pending.resolve(exit.value)
				else pending.reject(Cause.squash(exit.cause))
			}),
		),
	)
})
const clock = Context.get(Context.empty(), Clock.Clock)

function currentRollout(env: Env) {
	const real = realDatabases.get(env)
	const cache = real && rollouts.get(real)
	if (
		!cache ||
		clock.currentTimeMillisUnsafe() - cache.loadedAt > rolloutTtlMs
	) {
		// Deferred so the read outlives a response that finishes first.
		void deferWork('D1 replica read rollout was not read:', () =>
			runEdge(refreshD1ReplicaReadRollout(env)),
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
	const subject = readCookie(request, 'kody_session') ?? crypto.randomUUID()
	return fnv1a32(`${d1ReplicaReadsFlagKey}:${subject}`) % 100 < rollout.percent
}

function isRead(request: Request) {
	return request.method === 'GET' || request.method === 'HEAD'
}

/** Decide, before the request reads anything, how it may read `APP_DB`. */
export function beginD1ReplicaReads(request: Request, env: Env) {
	const context = getRequestContext(request)
	if (!context || !realDatabases.has(env)) return
	const rollout = currentRollout(env)
	const selected = isRead(request) && inRollout(request, rollout)
	context.d1ReplicaReads = {
		start: selected
			? startFromCookie(readCookie(request, d1FreshReadCookieName))
			: null,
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
 * what gets written: a page with no server handler of its own, or a GET
 * server function. Token links, OAuth callbacks, and webhooks never call it.
 */
export function allowReplicaReads(request?: Request) {
	const state = getRequestContext(request)?.d1ReplicaReads
	if (state?.start) state.allowed = true
}

type StatementMethod = 'first' | 'all' | 'run' | 'raw'
type RoutedStatement = {
	primary: D1PreparedStatement
	sql: string
	values: Array<unknown> | undefined
}
const routedStatements = new WeakMap<object, RoutedStatement>()

const primaryScope = new AsyncLocalStorage<true>()

/**
 * Run `work` against the primary whatever the request reads from. Only for
 * a write nothing in the response depends on and no permission gates, such
 * as telemetry; it does not make the request run again.
 */
export function runOnD1Primary<Result>(work: () => Result): Result {
	return primaryScope.run(true, work)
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
		state.retry = { reason: 'write', detail: `wrote (${statement})` }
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
function readWithPrimaryRetry<T>(
	real: D1Database,
	sqls: Array<string | undefined>,
	run: (session: D1DatabaseSession | undefined) => Promise<T>,
) {
	return runEdge(
		Effect.gen(function* () {
			const session = yield* Effect.try({
				try: () => requestSession(real, sqls),
				catch: toEffectError,
			})
			const query = outbound('d1ReplicaReads.query', () => run(session), {
				timeout: Duration.infinity,
			}).pipe(Effect.mapError(outboundCause))
			if (!session) return yield* query
			return yield* query.pipe(
				Effect.tapError((error) =>
					Effect.sync(() => {
						const state = getRequestContext()?.d1ReplicaReads
						if (state && !state.responded) {
							state.allowed = false
							state.retry = {
								reason: 'read_failed',
								detail: `a read failed (${String(error).slice(0, 200)})`,
							}
						}
					}),
				),
			)
		}),
	)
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
export function routeD1ReplicaReads(real: D1Database): D1Database {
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
	const result = Result.try({
		try: () => {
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
		},
		catch: (error) => error,
	})
	if (Result.isFailure(result))
		console.warn('D1 replica reads are not installed:', String(result.failure))
}

/**
 * The cookie the response of a request that wrote carries while the flag is
 * on: the primary's bookmark after the request's writes, so the browser's
 * next replica reads are at least that fresh. A GET that wrote counts too:
 * a sign-in callback creates the session its redirect target reads.
 */
export const d1FreshReadSetCookie = Effect.fn('d1ReplicaReads.freshCookie')(
	function* (request: Request, env: Env): Effect.fn.Return<string | undefined> {
		const state = getRequestContext(request)?.d1ReplicaReads
		const real = realDatabases.get(env)
		if (!state || !real) return undefined
		if (isRead(request) && !state.wrote) return undefined
		// On a new Worker instance the flag may not have loaded yet, and the next
		// page load could already read a replica, so an unknown flag counts as on.
		// Never wait for the flag: its read may not settle.
		const cache = rollouts.get(real)
		if (cache?.loaded && !cache.value.enabled) return undefined
		const value = yield* Effect.gen(function* () {
			const session = timeD1RoundTrips(real).withSession('first-primary')
			yield* outbound(
				'd1ReplicaReads.takeBookmark',
				() => session.prepare('SELECT 1').run(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
			const bookmark = session.getBookmark()
			return bookmark && bookmarkPattern.test(bookmark) ? bookmark : noBookmark
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					console.warn(
						'D1 bookmark was not taken:',
						String(Cause.squash(cause)),
					)
					return noBookmark
				}),
			),
		)
		const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : ''
		return `${d1FreshReadCookieName}=${value}; Path=/; Max-Age=${freshReadCookieSeconds}; HttpOnly; SameSite=Lax${secure}`
	},
)

function takePrimaryRetry(request: Request) {
	const context = getRequestContext(request)
	const state = context?.d1ReplicaReads
	if (!context || !state?.retry) return false
	console.warn(
		`D1 replica read retried on the primary: ${request.method} ${new URL(request.url).pathname} ${state.retry.detail}`,
	)
	state.retried = state.retry.reason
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
 * telemetry. Only GET and HEAD requests read replicas, so a rerun has no body
 * to replay.
 */
export function renderWithReplicaReads(
	request: Request,
	render: () => Effect.Effect<Response, unknown>,
) {
	return renderWithPrimaryRetry(request, render).pipe(
		Effect.onExit((exit) =>
			Effect.sync(() =>
				recordD1ReplicaRead(
					request,
					exit._tag === 'Success' ? exit.value.status : 500,
				),
			),
		),
	)
}

/** One countable point per request that read a replica, see `d1-replica-read-events.ts`. */
function recordD1ReplicaRead(request: Request, status: number) {
	const state = getRequestContext(request)?.d1ReplicaReads
	if (!state?.replicaRead || !state.events) return
	const events = state.events
	const result = Result.try({
		try: () =>
			events.writeDataPoint(
				buildD1ReplicaReadDataPoint({
					retry: state.retried,
					status,
					documentFailed: state.documentFailed === true,
					colo: state.colo,
				}),
			),
		catch: (error) => error,
	})
	if (Result.isFailure(result))
		console.warn('d1-replica-read-analytics-failed', result.failure)
}

const renderWithPrimaryRetry = Effect.fn(
	'd1ReplicaReads.renderWithPrimaryRetry',
)(function* (request: Request, render: () => Effect.Effect<Response, unknown>) {
	const rendered = yield* Effect.result(render())
	if (Result.isFailure(rendered)) {
		if (!takePrimaryRetry(request)) return yield* Effect.fail(rendered.failure)
		return yield* render()
	}
	const response = rendered.success
	if (takePrimaryRetry(request)) {
		const body = response.body
		if (body)
			yield* outbound('d1ReplicaReads.discardResponse', () => body.cancel(), {
				timeout: Duration.infinity,
			}).pipe(Effect.ignore, Effect.forkDetach({ startImmediately: true }))
		return yield* render()
	}
	const state = getRequestContext(request)?.d1ReplicaReads
	if (state) state.responded = true
	return response
})
