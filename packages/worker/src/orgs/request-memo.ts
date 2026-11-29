import * as Effect from 'effect/Effect'
import {
	getRequestContext,
	type RequestContext,
} from '#worker/request-context.ts'

const memoByRequest = new WeakMap<
	RequestContext,
	Map<string, Effect.Effect<unknown, unknown>>
>()

export const memoizeOrgRequest = Effect.fn(
	'orgs/request-memo.memoizeOrgRequest',
)(function* <A>(input: {
	key: string
	request?: Request
	load: () => Effect.Effect<A, unknown>
	isFresh?: (value: A) => Effect.Effect<boolean, unknown>
	readOnly?: boolean
}): Effect.fn.Return<A, unknown> {
	const request = getRequestContext(input.request)
	const method = request?.request.method
	if (!request || (input.readOnly && method !== 'GET' && method !== 'HEAD')) {
		return yield* input.load()
	}
	let memo = memoByRequest.get(request)
	if (!memo) {
		memo = new Map()
		memoByRequest.set(request, memo)
	}
	const previous = memo.get(input.key) as Effect.Effect<A, unknown> | undefined
	if (previous != null) {
		const value = yield* previous
		if (!input.isFresh || (yield* input.isFresh(value))) return value
	}
	const pending: Effect.Effect<A, unknown> = yield* Effect.cached(
		Effect.suspend(input.load).pipe(
			Effect.flatMap((value) =>
				input.isFresh
					? Effect.flatMap(input.isFresh(value), (fresh) =>
							fresh ? Effect.succeed(value) : input.load(),
						)
					: Effect.succeed(value),
			),
			Effect.onExit((exit) =>
				Effect.sync(() => {
					if (exit._tag === 'Failure' && memo.get(input.key) === pending) {
						memo.delete(input.key)
					}
				}),
			),
		),
	)
	memo.set(input.key, pending)
	return yield* pending
})
