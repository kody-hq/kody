// effect-edge: RPC proxy and waitUntil must preserve Promise boundaries
import { waitUntil } from 'cloudflare:workers'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Result from 'effect/Result'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import {
	recordUsage,
	type UsageEnv,
	type UsageOutcome,
} from './record-usage.ts'

export const durableObjectGbSecondsEventType = 'durable_object_gb_seconds'

/** Coalesced Durable Object metrics that share one burst queue. */
type DurableObjectUsageEventType =
	| typeof durableObjectGbSecondsEventType
	| 'durable_object_rows_read'
	| 'durable_object_platform_rows_read'

/**
 * Wait after the last RPC in a burst before writing one Analytics Engine
 * point. Sequential StorageRunner calls in one request then share a single
 * `writeDataPoint` instead of competing with `package_static_call` and
 * `outbound_fetch` for the per-invocation budget.
 */
export const durableObjectUsageCoalesceDelayMs = 25

/** Force a write if same-outcome RPCs keep resetting the debounce timer. */
export const durableObjectUsageMaxBurstMs = 5_000

type PendingDurableObjectUsage = {
	env: UsageEnv
	eventType: DurableObjectUsageEventType
	userId: string
	doClass: string
	outcome: UsageOutcome
	durationMs: number
	eventCount: number
	/** Package id when known; empty string coalesces with unset (Ad hoc). */
	packageId: string
	packageAppVisitorUserId?: string
	/** The agent profile behind the visit, when one acted for the visitor. */
	packageAppVisitorProfileId?: string
	/** The app's owning org when `userId` is a visiting org (ADR 0095). */
	packageAppOwnerOrgId?: string
	/** First queued event in this bucket; the flush writes this timestamp. */
	timestamp: string
}

const pendingByKey = new Map<string, PendingDurableObjectUsage>()
type PromiseResolvers<A> = {
	promise: Promise<A>
	resolve: (value: A) => void
	reject: (reason: unknown) => void
}

function promiseWithResolvers<A>(): PromiseResolvers<A> {
	return (
		Promise as PromiseConstructor & {
			withResolvers<T>(): PromiseResolvers<T>
		}
	).withResolvers<A>()
}

let coalesceTimer: PromiseResolvers<void> | null = null
let flushWaitUntil: PromiseResolvers<void> | null = null
// Serializes flushes; a waiter tolerates a flush whose request ended (see
// `flushQueuedDurableObjectUsage`).
let inFlightFlush: Promise<Exit.Exit<void, unknown>> | null = null
let burstStartedAt: number | null = null

function currentTimeMillis() {
	return Context.get(Context.empty(), Clock.Clock).currentTimeMillisUnsafe()
}

/**
 * Wrap a per-user Durable Object RPC stub so method calls record observe-only
 * `durable_object_gb_seconds` events. `durationMs` is RPC wall-clock; admin
 * display converts that to GB-s at the default 128 MB. Same-outcome RPCs in
 * one burst coalesce into a single write. Recording failures never surface
 * to the caller. Without `USAGE_EVENTS` the stub is returned unchanged so
 * local/test mocks that lack Analytics Engine do not attempt a D1 rollup.
 *
 * The wrapper must not use the RpcStub as the Proxy target or as `this` for
 * method getters. Cloudflare RPC binds stub methods to the receiver; a
 * Proxy-of-stub is not a valid RPC receiver and every call then throws
 * "Proxy could not be serialized because it is not a valid RPC receiver
 * type" — including `packageStorage()` get of a missing key.
 */
export function createMeteredDurableObjectStub<T extends object>(input: {
	env: UsageEnv
	userId: string
	doClass: string
	stub: T
}): T {
	if (!input.env.USAGE_EVENTS) return input.stub
	const stub = input.stub
	return new Proxy({} as T, {
		get(_target, prop) {
			if (prop === 'then') return undefined
			const value = Reflect.get(stub, prop, stub)
			if (typeof value !== 'function') return value
			return (...args: Array<unknown>) => {
				const startedAt = currentTimeMillis()
				const finish = (outcome: UsageOutcome) => {
					const attempt = Result.try(() =>
						queueDurableObjectUsage({
							env: input.env,
							eventType: durableObjectGbSecondsEventType,
							userId: input.userId,
							doClass: input.doClass,
							outcome,
							durationMs: currentTimeMillis() - startedAt,
							units: 1,
						}),
					)
					if (Result.isFailure(attempt)) {
						console.debug('durable-object-usage-failed', attempt.failure)
					}
				}
				const attempt = Result.try(
					() => Reflect.apply(value, stub, args) as unknown,
				)
				if (Result.isFailure(attempt)) {
					finish('error')
					throw attempt.failure
				}
				const result = attempt.success
				if (result && typeof result === 'object' && 'then' in result) {
					return runEdge(
						outbound(
							'durable-object-usage.rpc',
							() => result as PromiseLike<unknown>,
							{ timeout: Infinity },
						).pipe(
							Effect.tap(() => Effect.sync(() => finish('success'))),
							Effect.tapError(() => Effect.sync(() => finish('error'))),
						),
					)
				}
				finish('success')
				return result
			}
		},
	})
}

/**
 * Flush queued Durable Object duration now. Tests call this instead of
 * waiting for the coalesce timer; production waitUntil uses the same path.
 */
export const flushDurableObjectUsageWrites = Effect.fn(
	'durable-object-usage.flushDurableObjectUsageWrites',
)(function* () {
	if (coalesceTimer != null) {
		coalesceTimer.resolve(undefined)
		coalesceTimer = null
	}
	burstStartedAt = null
	const pending = flushWaitUntil
	flushWaitUntil = null
	yield* flushQueuedDurableObjectUsage().pipe(
		Effect.ensuring(
			Effect.sync(() => {
				if (pending) pending.resolve(undefined)
			}),
		),
	)
})

/**
 * Queue SQLite rows read by a per-user Durable Object into the same burst
 * as duration, so a run that issues many storage reads writes one Analytics
 * Engine point per (user, class, metric, outcome) instead of one per call.
 * Without `USAGE_EVENTS` (local dev, tests) it records directly so the D1
 * rollup fallback still sees each read.
 */
export function queueDurableObjectRowsRead(input: {
	env: UsageEnv
	eventType: 'durable_object_rows_read' | 'durable_object_platform_rows_read'
	userId: string
	doClass: string
	rowsRead: number
	outcome?: UsageOutcome
	packageId?: string | null
	packageAppVisitorUserId?: string
	/** The agent profile behind the visit, when one acted for the visitor. */
	packageAppVisitorProfileId?: string
	packageAppOwnerOrgId?: string
}): void {
	const attempt = Result.try(() => {
		if (!input.userId) return
		if (!Number.isFinite(input.rowsRead) || input.rowsRead < 1) return
		const rowsRead = Math.trunc(input.rowsRead)
		const outcome = input.outcome ?? 'success'
		const packageId = input.packageId?.trim() || ''
		const packageAppVisitorUserId = input.packageAppVisitorUserId
		const packageAppVisitorProfileId =
			input.packageAppVisitorProfileId?.trim() || undefined
		if (!input.env.USAGE_EVENTS) {
			void runEdge(
				recordUsage(input.env, {
					userId: input.userId,
					eventType: input.eventType,
					entityId: input.doClass,
					eventCount: rowsRead,
					outcome,
					...(packageId ? { packageId } : {}),
					...(packageAppVisitorUserId !== undefined
						? { packageAppVisitorUserId }
						: {}),
					...(packageAppVisitorProfileId ? { packageAppVisitorProfileId } : {}),
					...(input.packageAppOwnerOrgId
						? { packageAppOwnerOrgId: input.packageAppOwnerOrgId }
						: {}),
				}),
			).catch((error: unknown) => {
				console.debug('durable-object-rows-read-failed', error)
			})
			return
		}
		queueDurableObjectUsage({
			env: input.env,
			eventType: input.eventType,
			userId: input.userId,
			doClass: input.doClass,
			outcome,
			durationMs: 0,
			units: rowsRead,
			packageId,
			packageAppVisitorUserId,
			packageAppVisitorProfileId,
			packageAppOwnerOrgId: input.packageAppOwnerOrgId,
		})
	})
	if (Result.isFailure(attempt)) {
		console.debug('durable-object-rows-read-failed', attempt.failure)
	}
}

function queueDurableObjectUsage(input: {
	env: UsageEnv
	eventType: DurableObjectUsageEventType
	userId: string
	doClass: string
	outcome: UsageOutcome
	durationMs: number
	units: number
	packageId?: string
	packageAppVisitorUserId?: string
	/** The agent profile behind the visit, when one acted for the visitor. */
	packageAppVisitorProfileId?: string
	packageAppOwnerOrgId?: string
}) {
	const timestamp = new Date(currentTimeMillis()).toISOString()
	// Buckets never span a UTC month, so a burst that crosses midnight on the
	// last day cannot move earlier units into the next month's rollup.
	const month = timestamp.slice(0, 'YYYY-MM'.length)
	const packageId = input.packageId?.trim() || ''
	const packageAppVisitorUserId = input.packageAppVisitorUserId
	const packageAppVisitorProfileId =
		input.packageAppVisitorProfileId?.trim() || undefined
	const visitorKey =
		packageAppVisitorUserId === undefined
			? ''
			: `visitor:${packageAppVisitorUserId}\0${packageAppVisitorProfileId ?? ''}`
	const ownerOrgId = input.packageAppOwnerOrgId?.trim() || ''
	const key = `${input.eventType}\0${input.userId}\0${input.doClass}\0${input.outcome}\0${month}\0${packageId}\0${visitorKey}\0${ownerOrgId}`
	const existing = pendingByKey.get(key)
	if (existing) {
		existing.durationMs += input.durationMs
		existing.eventCount += input.units
	} else {
		pendingByKey.set(key, {
			env: input.env,
			eventType: input.eventType,
			userId: input.userId,
			doClass: input.doClass,
			outcome: input.outcome,
			durationMs: input.durationMs,
			eventCount: input.units,
			packageId,
			...(packageAppVisitorUserId !== undefined
				? { packageAppVisitorUserId }
				: {}),
			...(packageAppVisitorProfileId ? { packageAppVisitorProfileId } : {}),
			...(ownerOrgId ? { packageAppOwnerOrgId: ownerOrgId } : {}),
			timestamp,
		})
	}
	scheduleDurableObjectUsageFlush()
}

function scheduleDurableObjectUsageFlush() {
	if (coalesceTimer != null) {
		coalesceTimer.resolve(undefined)
	}
	const now = currentTimeMillis()
	if (burstStartedAt == null) burstStartedAt = now
	const remainingMs = Math.max(
		0,
		durableObjectUsageMaxBurstMs - (now - burstStartedAt),
	)
	if (remainingMs === 0) {
		void runEdge(flushDurableObjectUsageWrites())
		return
	}
	if (flushWaitUntil == null) {
		const pending = promiseWithResolvers<void>()
		const attempt = Result.try(() => waitUntil(pending.promise))
		if (Result.isSuccess(attempt)) {
			flushWaitUntil = pending
		} else {
			pending.resolve(undefined)
			console.debug('durable-object-usage-waituntil-failed', attempt.failure)
		}
	}
	const timer = promiseWithResolvers<void>()
	coalesceTimer = timer
	void runEdge(
		Effect.raceFirst(
			outbound('durable-object-usage.timer', () => timer.promise, {
				timeout: Infinity,
			}),
			Effect.sleep(
				Math.min(durableObjectUsageCoalesceDelayMs, remainingMs),
			).pipe(Effect.as(true)),
		).pipe(
			Effect.flatMap((elapsed) => {
				if (!elapsed || coalesceTimer !== timer) return Effect.void
				coalesceTimer = null
				return flushDurableObjectUsageWrites()
			}),
		),
	)
}

const flushQueuedDurableObjectUsage = Effect.fn(
	'durable-object-usage.flushQueuedDurableObjectUsage',
)(function* () {
	if (inFlightFlush) {
		// The previous flush may belong to a request that has since ended, and
		// its failure is not this flush's: only wait for it to finish. Its
		// buckets are already dequeued, so a failure loses only their metrics.
		const previous = yield* outbound(
			'durable-object-usage.waitForPreviousFlush',
			() => inFlightFlush!,
			{ timeout: Infinity },
		)
		if (Exit.isFailure(previous)) {
			console.debug(
				'durable-object-usage-previous-flush-failed',
				previous.cause,
			)
		}
		if (pendingByKey.size === 0) return
	}
	const buckets = [...pendingByKey.values()]
	pendingByKey.clear()
	if (buckets.length === 0) return
	const pending = promiseWithResolvers<Exit.Exit<void, unknown>>()
	const flush = pending.promise
	inFlightFlush = flush
	yield* Effect.forEach(
		buckets,
		(bucket) =>
			recordUsage(bucket.env, {
				userId: bucket.userId,
				eventType: bucket.eventType,
				entityId: bucket.doClass,
				...(bucket.eventType === durableObjectGbSecondsEventType
					? { durationMs: bucket.durationMs }
					: {}),
				eventCount: bucket.eventCount,
				outcome: bucket.outcome,
				timestamp: bucket.timestamp,
				...(bucket.packageId ? { packageId: bucket.packageId } : {}),
				...(bucket.packageAppVisitorUserId !== undefined
					? { packageAppVisitorUserId: bucket.packageAppVisitorUserId }
					: {}),
				...(bucket.packageAppVisitorProfileId
					? { packageAppVisitorProfileId: bucket.packageAppVisitorProfileId }
					: {}),
				...(bucket.packageAppOwnerOrgId
					? { packageAppOwnerOrgId: bucket.packageAppOwnerOrgId }
					: {}),
			}),
		{ concurrency: 'unbounded', discard: true },
	).pipe(
		Effect.onExit((exit) => Effect.sync(() => pending.resolve(exit))),
		Effect.ensuring(
			Effect.sync(() => {
				if (inFlightFlush === flush) inFlightFlush = null
			}),
		),
	)
})
