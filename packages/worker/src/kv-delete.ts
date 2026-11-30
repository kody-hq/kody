import * as Effect from 'effect/Effect'
import {
	kv as kvCall,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

const kvDeleteConcurrency = 25

export function deleteKvKeys(kv: KVNamespace, keys: ReadonlyArray<string>) {
	return Effect.forEach(
		keys,
		(key) =>
			Effect.sync(() => {
				kvCall('kvDelete.deleteKey', () => kv.delete(key)).pipe(
					Effect.mapError(outboundCause),
				)
			}),
		{ concurrency: kvDeleteConcurrency, discard: true },
	)
}

export const deleteKvKeysByPrefix = Effect.fn('kvDelete.deleteKeysByPrefix')(
	function* (input: {
		kv: KVNamespace
		prefix: string
		afterPageDeleted?: (keys: ReadonlyArray<string>) => void
	}) {
		let deleted = 0
		let cursor: string | undefined
		do {
			const page: KVNamespaceListResult<unknown, string> = yield* kvCall(
				'kvDelete.listKeys',
				() => input.kv.list({ prefix: input.prefix, cursor }),
			).pipe(Effect.mapError(outboundCause))
			const keys = page.keys.map((key) => key.name)
			const outOfScope = keys.find((key) => !key.startsWith(input.prefix))
			if (outOfScope) {
				return yield* Effect.fail(
					new Error(`KV listing returned out-of-scope key: ${outOfScope}`),
				)
			}
			yield* deleteKvKeys(input.kv, keys)
			input.afterPageDeleted?.(keys)
			deleted += keys.length
			cursor = page.list_complete ? undefined : page.cursor
		} while (cursor)
		return deleted
	},
)
