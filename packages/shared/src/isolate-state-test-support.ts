import * as Effect from 'effect/Effect'
import * as Duration from 'effect/Duration'
import { outbound } from './effect/outbound.ts'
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
			(work) =>
				outbound('isolate-state.pending', () => work, {
					timeout: Duration.infinity,
				}),
			{ concurrency: 'unbounded', discard: true },
		)
	},
)
