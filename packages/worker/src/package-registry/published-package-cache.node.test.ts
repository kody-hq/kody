import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { expect, test } from 'vitest'
import { PromiseLruCache } from './published-package-cache.ts'

test('an in-flight cache waiter does not run inside the owner fiber', async () => {
	const cache = new PromiseLruCache<string>()
	const gate = Promise.withResolvers<string>()
	const events: Array<string> = []
	const owner = runEdge(
		cache
			.getOrCreate({
				cacheKey: 'key',
				create: () =>
					outbound('cacheTest.load', () => gate.promise, {
						timeout: 'Infinity',
					}),
			})
			.pipe(Effect.tap(() => Effect.sync(() => events.push('owner')))),
	)
	const waiter = runEdge(
		cache
			.getOrCreate({
				cacheKey: 'key',
				create: () => Effect.die('expected to share the in-flight load'),
			})
			.pipe(Effect.tap(() => Effect.sync(() => events.push('waiter')))),
	)
	gate.resolve('value')

	await expect(owner).resolves.toBe('value')
	await expect(waiter).resolves.toBe('value')
	expect(events).toEqual(['owner', 'waiter'])
})
