import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'

/**
 * Feature-flag reads shared by one execution's fetch gateway calls (KODY-CS).
 * Each `KodyFetchGateway` call gets freshly deserialized props, so the
 * request-keyed memos never hit across an execution's fetches. The host mints
 * one `executionId` per run; gateway calls in this isolate that carry it reuse
 * flag results, and the next execution gets a new id and reads D1 again.
 * Scopes idle past the TTL (or beyond the cap) are dropped.
 *
 * Only settled values cross gateway calls. Each gateway call is its own
 * Workers request, and a request that awaits a promise another request is
 * still resolving has no I/O of its own, so the runtime cancels it as hung.
 * Concurrent calls each run their own read; one call's reads share in-flight.
 */
const executionIdleTtlMs = 5 * 60_000
const maxExecutions = 1_000

type SettledReads = Map<string, { value: unknown }>

type CallReads = {
	settled: SettledReads
	inFlight: Map<string, Effect.Effect<unknown, unknown, unknown>>
}

const readsByExecution = new Map<
	string,
	{ settled: SettledReads; expiresAtMs: number }
>()
const CurrentCallReads = Context.Reference<CallReads | null>(
	'feature-flags/current-call-reads',
	{ defaultValue: () => null },
)

/** Runs one gateway call in its execution's scope. */
export const runInFeatureFlagExecution = Effect.fn(
	'feature-flags.execution-scope.runInFeatureFlagExecution',
)(function* <Value, Failure, Services>(
	executionId: string | null | undefined,
	effect: Effect.Effect<Value, Failure, Services>,
) {
	if (!executionId) return yield* effect
	const nowMs = yield* Clock.currentTimeMillis
	const existing = readsByExecution.get(executionId)
	const settled: SettledReads =
		existing && existing.expiresAtMs > nowMs ? existing.settled : new Map()
	// Re-insert so iteration order is least recently used first.
	readsByExecution.delete(executionId)
	readsByExecution.set(executionId, {
		settled,
		expiresAtMs: nowMs + executionIdleTtlMs,
	})
	for (const [id, entry] of readsByExecution) {
		if (readsByExecution.size <= maxExecutions && entry.expiresAtMs > nowMs) {
			break
		}
		readsByExecution.delete(id)
	}
	return yield* effect.pipe(
		Effect.provideService(CurrentCallReads, { settled, inFlight: new Map() }),
	)
})

/**
 * Reuses `load`'s result for `key` within the current
 * {@link runInFeatureFlagExecution} scope; loads every time outside one.
 * Failures are not kept, so the next call retries.
 */
export const memoizeForFeatureFlagExecution = Effect.fn(
	'feature-flags.execution-scope.memoizeForFeatureFlagExecution',
)(function* <Value, Failure, Services>(
	key: string,
	load: () => Effect.Effect<Value, Failure, Services>,
) {
	const reads = yield* CurrentCallReads
	if (!reads) return yield* load()
	const settled = reads.settled.get(key)
	if (settled) return settled.value as Value
	const pending = reads.inFlight.get(key) as
		| Effect.Effect<Value, Failure, Services>
		| undefined
	if (pending != null) return yield* pending
	const read = yield* Effect.cached(
		Effect.suspend(load).pipe(
			Effect.tap((value) =>
				Effect.sync(() => reads.settled.set(key, { value })),
			),
			Effect.ensuring(Effect.sync(() => reads.inFlight.delete(key))),
		),
	)
	reads.inFlight.set(key, read)
	return yield* read
})
