import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'

export function mockEffect<Args extends Array<unknown>>(
	mock: (...args: Args) => unknown,
) {
	return (...args: Args) =>
		Effect.tryPromise({
			try: () => Promise.resolve(mock(...args)),
			catch: toEffectError,
		}).pipe(
			Effect.flatMap((result) =>
				Effect.isEffect(result) ? result : Effect.succeed(result),
			),
		)
}
