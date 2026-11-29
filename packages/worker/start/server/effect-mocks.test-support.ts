import * as Effect from 'effect/Effect'

export function mockEffect<Args extends Array<unknown>>(
	mock: (...args: Args) => unknown,
) {
	return (...args: Args) =>
		Effect.tryPromise({
			try: () => Promise.resolve(mock(...args)),
			catch: (error) => error,
		}).pipe(
			Effect.flatMap((result) =>
				Effect.isEffect(result) ? result : Effect.succeed(result),
			),
		)
}
