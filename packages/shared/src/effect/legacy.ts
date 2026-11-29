import * as Effect from 'effect/Effect'

// Remove when: the final Effect migration removes the remaining Promise call sites.
export const legacy = <A>(
	label: string,
	thunk: () => PromiseLike<A>,
): Effect.Effect<A, unknown> =>
	Effect.callback<A, unknown>((resume) => {
		void Promise.resolve()
			.then(thunk)
			.then(
				(value) => resume(Effect.succeed(value)),
				(cause) => resume(Effect.fail(cause)),
			)
	}).pipe(Effect.withSpan(`legacy.${label}`))
