import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	kv as kvCall,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { McpCallerError } from '#mcp/caller-error.ts'

export const kvDeleteMaxKeys = 100
const kvDeleteConcurrency = 4

export type KvDeleteResult = {
	deleted: Array<string>
	failed: Array<{ key: string; reason: string }>
}

/**
 * Deletes up to `kvDeleteMaxKeys` keys, each under the KV outbound deadline.
 * A key that fails or times out lands in `failed` without stopping the rest.
 */
export const deleteKvKeys = Effect.fn('kvDelete.deleteKeys')(function* (
	kv: KVNamespace,
	keys: ReadonlyArray<string>,
) {
	if (keys.length > kvDeleteMaxKeys) {
		return yield* Effect.fail(
			new McpCallerError(
				`deleteKvKeys accepts at most ${kvDeleteMaxKeys} keys; received ${keys.length}.`,
			),
		)
	}
	const outcomes = yield* Effect.forEach(
		keys,
		(key) =>
			Effect.result(kvCall('kvDelete.deleteKey', () => kv.delete(key))).pipe(
				Effect.map((outcome) => ({ key, outcome })),
			),
		{ concurrency: kvDeleteConcurrency },
	)
	const result: KvDeleteResult = { deleted: [], failed: [] }
	for (const { key, outcome } of outcomes) {
		if (Result.isSuccess(outcome)) {
			result.deleted.push(key)
		} else {
			result.failed.push({ key, reason: outcome.failure.message })
		}
	}
	return result
})

/** Deletes every key in `kvDeleteMaxKeys` batches; fails if any key failed. */
export const deleteAllKvKeys = Effect.fn('kvDelete.deleteAllKeys')(function* (
	kv: KVNamespace,
	keys: ReadonlyArray<string>,
) {
	const failed: KvDeleteResult['failed'] = []
	for (let start = 0; start < keys.length; start += kvDeleteMaxKeys) {
		const batch = yield* deleteKvKeys(
			kv,
			keys.slice(start, start + kvDeleteMaxKeys),
		)
		failed.push(...batch.failed)
	}
	const [first] = failed
	if (first) {
		return yield* Effect.fail(
			new Error(
				`Failed to delete ${failed.length} of ${keys.length} KV keys; first: ${first.key} (${first.reason})`,
			),
		)
	}
})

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
			yield* deleteAllKvKeys(input.kv, keys)
			input.afterPageDeleted?.(keys)
			deleted += keys.length
			cursor = page.list_complete ? undefined : page.cursor
		} while (cursor)
		return deleted
	},
)
