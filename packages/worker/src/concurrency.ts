import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'

export function mapWithConcurrency<T, R>(
	items: ReadonlyArray<T>,
	concurrency: number,
	mapper: (item: T) => Promise<R>,
) {
	const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length))
	const results: Array<R> = Array.from({ length: items.length })
	if (!Number.isFinite(limit)) return Effect.sync(() => results.slice())
	return Effect.forEach(
		items,
		(item) => legacy('mapWithConcurrency.mapper', () => mapper(item)),
		{ concurrency: limit },
	)
}
