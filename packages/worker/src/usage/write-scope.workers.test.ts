import { env, runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { meterNamedWrites, withWriteAttribution } from './write-scope.ts'
import { flushDurableObjectUsageWrites } from './durable-object-usage.ts'

test('native storage preserves receivers and reports committed writes to the visiting org', async () => {
	const stub = env.STORAGE_RUNNER.getByName(
		JSON.stringify(['owner', crypto.randomUUID()]),
	)
	await runInDurableObject(stub, async (_, ctx) => {
		const events: Array<AnalyticsEngineDataPoint> = []
		const metered = meterNamedWrites(
			ctx,
			{
				...env,
				SENTRY_ENVIRONMENT: 'production',
				USAGE_EVENTS: {
					writeDataPoint(point) {
						if (point) events.push(point)
					},
				},
			},
			'StorageRunner',
		)
		const { storage } = metered
		ctx.storage.sql.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY)')
		expect(() =>
			storage.transactionSync(() => {
				storage.sql.exec('INSERT INTO sample VALUES (1)')
				throw new Error('rollback')
			}),
		).toThrow('rollback')
		await withWriteAttribution(
			{ meterUserId: 'visitor', actorUserId: 'person' },
			async () => {
				storage.transactionSync(() => {
					storage.sql.exec('INSERT INTO sample VALUES (1), (2)')
					storage.kv.put('x', 1)
				})
				await storage.put({ a: 1, b: 2 })
				expect(await storage.get('x')).toBe(1)
				expect(storage.sql.exec('SELECT * FROM sample').toArray()).toHaveLength(
					2,
				)
			},
		)
		await flushDurableObjectUsageWrites()
		expect(events).toHaveLength(1)
		expect(events[0]?.blobs).toEqual(
			expect.arrayContaining([
				'visitor',
				'durable_object_rows_written',
				'StorageRunner',
				'person',
				'owner',
			]),
		)
		expect(events[0]?.doubles?.[2]).toBe(5)
	})
})
