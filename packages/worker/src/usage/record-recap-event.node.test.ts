import { expect, test, vi } from 'vitest'
import {
	isRecapEventType,
	recapEventTypes,
} from '#universal/recap-event-types.ts'
import { recordRecapEvent } from './record-recap-event.ts'

function dataset() {
	const writes: Array<AnalyticsEngineDataPoint> = []
	return {
		writes,
		binding: {
			writeDataPoint(point?: AnalyticsEngineDataPoint) {
				if (point) writes.push(point)
			},
		} as AnalyticsEngineDataset,
	}
}

test('writes only org id, event type, actor id, entity id, and a count', () => {
	const { writes, binding } = dataset()
	recordRecapEvent(
		{ RECAP_EVENTS: binding },
		{
			orgId: 'org-1',
			actorUserId: 'person-1',
			eventType: 'package_publish',
			entityId: 'pkg-1',
		},
	)
	expect(writes).toEqual([
		{
			indexes: ['org-1'],
			blobs: ['org-1', 'package_publish', 'person-1', 'pkg-1'],
			doubles: [1],
		},
	])
})

test('search events carry no entity (no query text)', () => {
	const { writes, binding } = dataset()
	recordRecapEvent(
		{ RECAP_EVENTS: binding },
		{ orgId: 'org-1', actorUserId: 'person-1', eventType: 'search' },
	)
	expect(writes[0]!.blobs).toEqual(['org-1', 'search', 'person-1', ''])
})

test('clamps entity ids and skips writes without both ids', () => {
	const { writes, binding } = dataset()
	recordRecapEvent(
		{ RECAP_EVENTS: binding },
		{
			orgId: 'org-1',
			actorUserId: 'person-1',
			eventType: 'credential_connect',
			entityId: 'x'.repeat(500),
		},
	)
	recordRecapEvent(
		{ RECAP_EVENTS: binding },
		{ orgId: '', actorUserId: 'person-1', eventType: 'search' },
	)
	recordRecapEvent(
		{ RECAP_EVENTS: binding },
		{ orgId: 'org-1', actorUserId: '', eventType: 'search' },
	)
	expect(writes).toHaveLength(1)
	expect(String(writes[0]!.blobs![3]).length).toBe(200)
})

test('never throws: missing binding is a no-op and write errors are swallowed', () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	expect(() =>
		recordRecapEvent(
			{},
			{ orgId: 'org-1', actorUserId: 'person-1', eventType: 'app_open' },
		),
	).not.toThrow()
	expect(() =>
		recordRecapEvent(
			{
				RECAP_EVENTS: {
					writeDataPoint() {
						throw new Error('boom')
					},
				} as AnalyticsEngineDataset,
			},
			{ orgId: 'org-1', actorUserId: 'person-1', eventType: 'app_open' },
		),
	).not.toThrow()
	expect(warn).toHaveBeenCalledTimes(1)
	warn.mockRestore()
})

test('recap event types are a closed union', () => {
	expect(recapEventTypes).toEqual([
		'search',
		'package_publish',
		'app_open',
		'credential_connect',
	])
	expect(isRecapEventType('search')).toBe(true)
	expect(isRecapEventType('query_text')).toBe(false)
})
