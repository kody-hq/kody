import { env, runInDurableObject } from 'cloudflare:test'
import { expect, test, vi } from 'vitest'
import { meterNamedWrites, withWriteAttribution } from './write-scope.ts'
import { flushDurableObjectUsageWrites } from './durable-object-usage.ts'
import { UserMeter } from '#worker/entitlements/user-meter-do.ts'
import { StorageRunner } from '#worker/storage-runner-object.ts'
import { RepoSession } from '#worker/repo/repo-session-do.ts'

test('the runtime accepts metered objects and attributes their first writes once', async () => {
	const events: Array<AnalyticsEngineDataPoint> = []
	const production: Env = {
		...env,
		SENTRY_ENVIRONMENT: 'production',
		USAGE_EVENTS: {
			writeDataPoint(point) {
				if (point) events.push(point)
			},
		},
	}
	const owner = crypto.randomUUID()
	await runInDurableObject(env.USER_METER.getByName(owner), async (_, ctx) => {
		const meter = new UserMeter(ctx, production)
		const now = new Date().toISOString()
		const result = await meter.initialize({
			resource: 'email_sends_per_day',
			day: now.slice(0, 10),
			count: 1,
			updatedAt: now,
		})
		expect(result.created).toBe(true)
		await vi.waitFor(() => {
			expect(
				events.some(
					(event) =>
						event.blobs?.includes('UserMeter') &&
						event.blobs.includes(owner) &&
						event.blobs.includes('durable_object_rows_written'),
				),
			).toBe(true)
		})
	})
	const runner = env.STORAGE_RUNNER.getByName(JSON.stringify([owner, 'notes']))
	await runInDurableObject(runner, async (_, ctx) => {
		const store = new StorageRunner(ctx, production)
		await store.setValue(
			{ key: 'title', value: 'Draft' },
			{
				meterUserId: 'visitor',
				actorUserId: 'editor',
			},
		)
		expect(await ctx.storage.get('title')).toBe('Draft')
		await vi.waitFor(() => {
			const writes = events.filter(
				(event) =>
					event.blobs?.includes('StorageRunner') &&
					event.blobs.includes('durable_object_rows_written'),
			)
			expect(writes).toHaveLength(1)
			expect(writes[0]?.blobs).toEqual(
				expect.arrayContaining([owner, 'visitor', 'editor']),
			)
			expect(writes[0]?.doubles?.[2]).toBe(1)
		})
	})
	const sessionId = crypto.randomUUID()
	await runInDurableObject(
		env.REPO_SESSION.getByName(sessionId),
		async (_, ctx) => {
			const session = new RepoSession(ctx, production)
			await ctx.storage.put(`repo-session:state:${sessionId}`, {
				sessionRow: { id: sessionId, user_id: owner },
			})
			await session['readCachedSessionState'](sessionId)
			await session.workspace.writeFile('/note.txt', 'Draft')
			await vi.waitFor(() => {
				expect(
					events.some(
						(event) =>
							event.blobs?.includes('RepoSession') &&
							event.blobs.includes(owner) &&
							event.blobs.includes('durable_object_rows_written'),
					),
				).toBe(true)
			})
		},
	)
})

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
		await flushDurableObjectUsageWrites(ctx)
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
