import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'

const recordUsage = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('./record-usage.ts', () => ({
	recordUsage,
}))

vi.mock('cloudflare:workers', () => ({
	waitUntil: vi.fn(),
}))

import {
	recordDurableObjectPlatformRowsRead,
	recordDurableObjectRowsRead,
	recordDurableObjectRowsWritten,
} from './durable-object-rows.ts'
import { flushDurableObjectUsageWrites } from './durable-object-usage.ts'

test('writes coalesce by actor and class, ignoring missing and invalid counts', async () => {
	const env = { USAGE_EVENTS: { writeDataPoint() {} } }
	const input = {
		env,
		userId: 'org',
		doClass: 'StorageRunner',
		actorUserId: 'one',
	}
	for (const rowsWritten of [0, -1, NaN, 2, 3]) {
		recordDurableObjectRowsWritten({ ...input, rowsWritten })
	}
	recordDurableObjectRowsWritten({
		...input,
		rowsWritten: 4,
		actorUserId: 'two',
	})
	recordDurableObjectRowsWritten({ ...input, rowsWritten: 20, env: {} })
	await flushDurableObjectUsageWrites()
	expect(recordUsage).toHaveBeenCalledTimes(2)
	for (const [actorUserId, eventCount] of [
		['one', 5],
		['two', 4],
	]) {
		expect(recordUsage).toHaveBeenCalledWith(
			env,
			expect.objectContaining({
				userId: 'org',
				actorUserId,
				eventCount,
				entityId: 'StorageRunner',
				eventType: 'durable_object_rows_written',
			}),
		)
	}
})

test('objects for the same org flush only their own storage writes', async () => {
	const first = {} as DurableObjectState
	const second = {} as DurableObjectState
	const input = {
		env: { USAGE_EVENTS: { writeDataPoint() {} } },
		userId: 'org',
		doClass: 'StorageRunner',
	}
	recordDurableObjectRowsWritten({ ...input, ctx: first, rowsWritten: 2 })
	recordDurableObjectRowsWritten({ ...input, ctx: second, rowsWritten: 3 })
	await flushDurableObjectUsageWrites(second)
	expect(recordUsage).toHaveBeenCalledTimes(1)
	expect(recordUsage).toHaveBeenLastCalledWith(
		input.env,
		expect.objectContaining({ eventCount: 3 }),
	)
	await flushDurableObjectUsageWrites(first)
	expect(recordUsage).toHaveBeenLastCalledWith(
		input.env,
		expect.objectContaining({ eventCount: 2 }),
	)
})

test('without Analytics Engine each read records directly with the truncated count', () => {
	recordDurableObjectRowsRead({
		env: {},
		userId: ownerIdFromStored('user-1'),
		doClass: 'StorageRunner',
		rowsRead: 12.9,
	})
	expect(recordUsage).toHaveBeenCalledWith(
		{},
		{
			userId: ownerIdFromStored('user-1'),
			eventType: 'durable_object_rows_read',
			entityId: 'StorageRunner',
			eventCount: 12,
			outcome: 'success',
		},
	)
})

test('platform rows-read needs Analytics Engine (no per-statement D1 fallback)', () => {
	recordDurableObjectPlatformRowsRead({
		env: {},
		userId: ownerIdFromStored('user-1'),
		doClass: 'RunLog',
		rowsRead: 40,
	})
	expect(recordUsage).not.toHaveBeenCalled()
})

test('with Analytics Engine a burst of reads writes one point per metric and class', async () => {
	const env = { USAGE_EVENTS: { writeDataPoint() {} } }
	for (let index = 0; index < 300; index += 1) {
		recordDurableObjectRowsRead({
			env,
			userId: ownerIdFromStored('user-1'),
			doClass: 'StorageRunner',
			rowsRead: 2,
		})
	}
	recordDurableObjectPlatformRowsRead({
		env,
		userId: ownerIdFromStored('user-1'),
		doClass: 'RunLog',
		rowsRead: 40,
	})
	recordDurableObjectPlatformRowsRead({
		env,
		userId: ownerIdFromStored('user-1'),
		doClass: 'RunLog',
		rowsRead: 2,
	})
	expect(recordUsage).not.toHaveBeenCalled()

	await flushDurableObjectUsageWrites()
	expect(recordUsage).toHaveBeenCalledTimes(2)
	expect(recordUsage).toHaveBeenCalledWith(env, {
		userId: ownerIdFromStored('user-1'),
		eventType: 'durable_object_rows_read',
		entityId: 'StorageRunner',
		eventCount: 600,
		outcome: 'success',
		timestamp: expect.any(String),
	})
	expect(recordUsage).toHaveBeenCalledWith(env, {
		userId: ownerIdFromStored('user-1'),
		eventType: 'durable_object_platform_rows_read',
		entityId: 'RunLog',
		eventCount: 42,
		outcome: 'success',
		timestamp: expect.any(String),
	})
})
