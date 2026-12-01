import { getRequestContext } from '#worker/request-context.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'

/**
 * How many binding round trips a request waited on one after another, and
 * the time spent in each Durable Object or service binding. Production safe:
 * only binding names and counts reach the Server-Timing header, never SQL,
 * ids, or arguments.
 */
export type RoundTripTotals = {
	/** Deepest chain of round trips (D1 and bindings) where each began after the previous one settled. */
	depth: number
	/** The same chain counting D1 only. */
	d1Depth: number
	bindings: Map<string, { calls: number; wallMs: number }>
	/** The round trips on the deepest chain, outermost first. */
	chain: ReadonlyArray<{ label: string; ms: number }>
}

function totalsForCurrentRequest() {
	const context = getRequestContext()
	if (!context) return undefined
	context.roundTrips ??= {
		depth: 0,
		d1Depth: 0,
		bindings: new Map(),
		chain: [],
	}
	return context.roundTrips
}

/**
 * Mark the start of one round trip (`binding` null for D1). Call the result
 * when it settles. A round trip that starts after another settled sits one
 * level deeper than it, so parallel reads share a level. `label` names the
 * call in the deepest chain; it is computed only when a request is measured.
 */
export function beginRoundTrip(binding: string | null, label?: () => string) {
	const totals = totalsForCurrentRequest()
	if (!totals) return () => {}
	const startedAt = Date.now()
	const level = totals.depth + 1
	const d1Level = totals.d1Depth + 1
	const before = totals.chain
	return () => {
		const ms = Date.now() - startedAt
		if (level > totals.depth) {
			totals.chain = [...before, { label: label?.() ?? binding ?? 'D1', ms }]
		}
		totals.depth = Math.max(totals.depth, level)
		if (binding === null) {
			totals.d1Depth = Math.max(totals.d1Depth, d1Level)
			return
		}
		const entry = totals.bindings.get(binding) ?? { calls: 0, wallMs: 0 }
		entry.calls += 1
		entry.wallMs += ms
		totals.bindings.set(binding, entry)
	}
}

/**
 * A Durable Object stub or service binding whose promise-returning calls are
 * timed under `binding`. Results pass through unchanged.
 */
export function timeBindingCalls<Stub extends object>(
	binding: string,
	stub: Stub,
): Stub {
	if (!getRequestContext()) return stub
	return new Proxy(stub, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target) as unknown
			if (typeof value !== 'function' || typeof prop === 'symbol') {
				return value
			}
			if (prop === 'then') return value
			return (...args: Array<unknown>) => {
				const settle = beginRoundTrip(binding, () => `${binding}.${prop}`)
				const result = Reflect.apply(value, target, args) as unknown
				if (
					!result ||
					typeof (result as PromiseLike<unknown>).then !== 'function'
				) {
					settle()
					return result
				}
				return Promise.resolve(result as PromiseLike<unknown>).then(
					(resolved) => {
						settle()
						return resolved
					},
					(error: unknown) => {
						settle()
						throw error
					},
				)
			}
		},
	})
}

/** `depth` and `d1-depth` as desc counts; one `binding-<NAME>` entry per binding. */
export function roundTripServerTiming(
	totals: RoundTripTotals | undefined,
): Array<ServerTimingEntry> {
	if (!totals || totals.depth === 0) return []
	const entries: Array<ServerTimingEntry> = [
		{ name: 'depth', durationMs: 0, desc: `${totals.depth}` },
		{ name: 'd1-depth', durationMs: 0, desc: `${totals.d1Depth}` },
	]
	for (const [binding, { calls, wallMs }] of [...totals.bindings].sort()) {
		entries.push({
			name: `binding-${binding}`,
			durationMs: wallMs,
			desc: `${calls}`,
		})
	}
	return entries
}

export const roundTripTraceHeaderName = 'x-kody-round-trips'

/**
 * Depth, time on the deepest chain, and the calls on it, for dev and preview
 * responses only: D1 labels name tables, which production does not expose.
 * A request with no round trips reports depth 0, so a missing header means
 * the trace is off rather than a free page.
 */
export function roundTripTraceHeader(totals: RoundTripTotals | undefined) {
	if (!totals) return 'depth=0; ms=0; chain=""'
	const ms = totals.chain.reduce((sum, step) => sum + step.ms, 0)
	const chain = totals.chain
		.map((step) => `${step.label} ${step.ms}ms`)
		.join(' > ')
	return `depth=${totals.depth}; ms=${ms}; chain="${chain}"`
}
