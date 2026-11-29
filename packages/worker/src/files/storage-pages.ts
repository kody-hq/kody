import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'

/** Durable Object KV lists are bounded. Scan explicitly for backup and maintenance. */
export const allStorageRows = Effect.fn('files.allStorageRows')(function* <T>(
	storage: Pick<DurableObjectStorage, 'list'>,
	prefix: string,
): Effect.fn.Return<Map<string, T>, unknown> {
	const result = new Map<string, T>()
	let startAfter: string | undefined
	for (;;) {
		const page = yield* durableObject('files.listStoragePage', () =>
			storage.list<T>({ prefix, startAfter, limit: 500 }),
		).pipe(Effect.mapError(outboundCause))
		for (const [key, value] of page) result.set(key, value)
		if (page.size < 500) return result
		startAfter = Array.from(page.keys()).at(-1)
	}
})
