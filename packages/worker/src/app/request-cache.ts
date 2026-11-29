import {
	getRequestContext,
	type RequestContext,
} from '#worker/request-context.ts'
import type { DataCacheLookup } from '#app/data-cache.ts'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

type RequestMeta = {
	dataCacheLookup?: DataCacheLookup
}

const requestMetaStore = new WeakMap<Request, RequestMeta>()
const requestMemo = new WeakMap<RequestContext, Map<string, unknown>>()

export const memoizeAppEffectPerRequest = Effect.fn(
	'request-cache.memoizeAppEffectPerRequest',
)(function* <A>(input: {
	request?: Request
	key: string
	load: () => Effect.Effect<A, unknown>
}) {
	const context = getRequestContext(input.request)
	if (!context) return yield* input.load()
	let memo = requestMemo.get(context)
	if (!memo) {
		memo = new Map()
		requestMemo.set(context, memo)
	}
	const entries = memo
	const pending = entries.get(input.key) as
		| Deferred.Deferred<A, unknown>
		| undefined
	if (pending) return yield* Deferred.await(pending)
	return yield* Effect.uninterruptibleMask((restore) =>
		Effect.gen(function* () {
			const loading = Deferred.makeUnsafe<A, unknown>()
			entries.set(input.key, loading)
			const load = Effect.exit(Effect.suspend(input.load)).pipe(
				Effect.flatMap((exit) => {
					if (Exit.isFailure(exit)) entries.delete(input.key)
					return Deferred.done(loading, exit)
				}),
				Effect.forkDetach({ startImmediately: true, uninterruptible: false }),
			)
			yield* load
			return yield* restore(Deferred.await(loading))
		}),
	)
})

function getRequestMeta(request: Request): RequestMeta {
	let meta = requestMetaStore.get(request)
	if (!meta) {
		meta = {}
		requestMetaStore.set(request, meta)
	}
	return meta
}

export function setRequestDataCacheLookup(
	request: Request,
	lookup: DataCacheLookup,
) {
	getRequestMeta(request).dataCacheLookup = lookup
}

export function getRequestDataCacheLookup(
	request: Request,
): DataCacheLookup | undefined {
	return requestMetaStore.get(request)?.dataCacheLookup
}
