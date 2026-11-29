import * as Effect from 'effect/Effect'
import { legacy } from './effect/legacy.ts'
import { isolateStateRegistry } from './isolate-state.ts'

/** Start the next case as if it ran on a fresh isolate. */
export function resetIsolateState(): void {
	for (const slot of isolateStateRegistry()) slot.reset()
}

/** Await fire-and-forget work tracked by `isolateState({ pending })`. */
export const settleIsolateState = Effect.fn('isolate-state.settleIsolateState')(
	function* () {
		const pending = [...isolateStateRegistry()].flatMap((slot) => [
			...slot.pending(),
		])
		yield* Effect.forEach(
			pending,
			(work) => legacy('isolate-state.pending', () => work),
			{ concurrency: 'unbounded', discard: true },
		)
	},
)
