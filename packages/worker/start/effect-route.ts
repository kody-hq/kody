// effect-edge: TanStack server route handlers
import type * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'

export function effectRoute<Args extends ReadonlyArray<unknown>, A, E>(
	handler: (...args: Args) => Effect.Effect<A, E, never>,
): (...args: Args) => Promise<A> {
	return (...args) => runEdge(handler(...args))
}
