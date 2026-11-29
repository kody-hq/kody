import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	applyOutboundConsecutiveFailureTracking,
	clearOutboundDeliveryPause,
	loadOutboundDeliveryPause,
	outboundConsecutiveFailurePauseThreshold,
} from './outbound-consecutive-failures.ts'

async function createOrgDb() {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await db
		.prepare(
			`CREATE TABLE orgs (
				id TEXT PRIMARY KEY NOT NULL,
				email_outbound_consecutive_failures INTEGER NOT NULL DEFAULT 0,
				email_outbound_delivery_paused_at TEXT,
				email_outbound_failure_watermark_at TEXT,
				updated_at TEXT,
				deleted_at TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE email_outbound_failure_tracking (
				provider_event_id TEXT PRIMARY KEY NOT NULL,
				user_id TEXT NOT NULL,
				delivery_status TEXT NOT NULL,
				created_at TEXT NOT NULL,
				applied_at TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`INSERT INTO orgs (id, email_outbound_consecutive_failures, updated_at)
			 VALUES (?, 0, ?)`,
		)
		.bind('org_user_1', '2026-10-17T00:00:00.000Z')
		.run()
	return db
}

test('pauses after N consecutive terminal failures and clears on deliver or resume', async () => {
	consoleWarn.mockImplementation(() => {})
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	for (let i = 1; i < outboundConsecutiveFailurePauseThreshold; i++) {
		const result = await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'failed',
				providerEventId: `event-fail-${i}`,
				eventTimestamp: `2026-10-17T12:00:0${i}.000Z`,
			}),
		)
		expect(result).toEqual({ paused: false, consecutiveFailures: i })
		expect(
			await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
		).toMatchObject({
			pausedAt: null,
			consecutiveFailures: i,
		})
	}

	const paused = await runEdge(
		applyOutboundConsecutiveFailureTracking({
			db,
			ownerId,
			deliveryStatus: 'failed',
			providerEventId: 'event-fail-threshold',
			eventTimestamp: '2026-10-17T12:00:00.000Z',
			now: new Date('2026-10-17T12:00:00.000Z'),
		}),
	)
	expect(paused.paused).toBe(true)
	expect(paused.consecutiveFailures).toBe(
		outboundConsecutiveFailurePauseThreshold,
	)
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		pausedAt: '2026-10-17T12:00:00.000Z',
		consecutiveFailures: outboundConsecutiveFailurePauseThreshold,
	})

	await runEdge(
		applyOutboundConsecutiveFailureTracking({
			db,
			ownerId,
			deliveryStatus: 'delivered',
			providerEventId: 'event-delivered-1',
			eventTimestamp: '2026-10-17T12:01:00.000Z',
			messageDeliveryStatusAt: '2026-10-17T12:01:00.000Z',
		}),
	)
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		pausedAt: '2026-10-17T12:00:00.000Z',
		consecutiveFailures: 0,
	})

	expect(
		await runEdge(
			clearOutboundDeliveryPause({
				db,
				ownerId,
				now: new Date('2026-10-17T13:00:00.000Z'),
			}),
		),
	).toBe(true)
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		pausedAt: null,
		consecutiveFailures: 0,
	})
	expect(consoleWarn).toHaveBeenCalledWith('email-outbound-delivery-paused', {
		consecutiveFailures: outboundConsecutiveFailurePauseThreshold,
		deliveryStatus: 'failed',
	})
})

test('duplicate provider event ids do not inflate the consecutive-failure counter', async () => {
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'bounced',
				providerEventId: 'event-same',
				eventTimestamp: '2026-10-17T12:00:00.000Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 1 })
	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'bounced',
				providerEventId: 'event-same',
				eventTimestamp: '2026-10-17T12:00:00.000Z',
				messageDeliveryStatusAt: '2026-10-17T12:00:00.000Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 1 })
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		consecutiveFailures: 1,
	})
})

test('a pending failure count is applied on retry after a mid-flight crash', async () => {
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	// Simulate: provider event was recorded and a pending tracking row was
	// written, then processing crashed before the counter update + applied mark.
	await db
		.prepare(
			`INSERT INTO email_outbound_failure_tracking (
				provider_event_id, user_id, delivery_status, created_at, applied_at
			) VALUES (?, ?, ?, ?, NULL)`,
		)
		.bind('event-pending', ownerId, 'failed', '2026-10-17T12:00:00.000Z')
		.run()

	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'failed',
				providerEventId: 'event-pending',
				eventTimestamp: '2026-10-17T12:00:00.000Z',
				messageDeliveryStatusAt: '2026-10-17T12:00:00.000Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 1 })

	const tracking = await db
		.prepare(
			`SELECT applied_at AS appliedAt
			 FROM email_outbound_failure_tracking
			 WHERE provider_event_id = ?`,
		)
		.bind('event-pending')
		.first<{ appliedAt: string | null }>()
	expect(tracking?.appliedAt).toEqual(expect.any(String))

	// A later duplicate queue delivery must not count again.
	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'failed',
				providerEventId: 'event-pending',
				eventTimestamp: '2026-10-17T12:00:00.000Z',
				messageDeliveryStatusAt: '2026-10-17T12:00:00.000Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 1 })
})

test('applied retry still pauses when the count already hit the threshold', async () => {
	consoleWarn.mockImplementation(() => {})
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	// Crash after increment+applied but before pause: count is at threshold,
	// applied_at is set, paused_at is still null.
	await db
		.prepare(
			`UPDATE orgs
			 SET email_outbound_consecutive_failures = ?`,
		)
		.bind(outboundConsecutiveFailurePauseThreshold)
		.run()
	await db
		.prepare(
			`INSERT INTO email_outbound_failure_tracking (
				provider_event_id, user_id, delivery_status, created_at, applied_at
			) VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(
			'event-threshold',
			ownerId,
			'failed',
			'2026-10-17T12:00:00.000Z',
			'2026-10-17T12:00:01.000Z',
		)
		.run()

	const result = await runEdge(
		applyOutboundConsecutiveFailureTracking({
			db,
			ownerId,
			deliveryStatus: 'failed',
			providerEventId: 'event-threshold',
			eventTimestamp: '2026-10-17T12:00:00.000Z',
			messageDeliveryStatusAt: '2026-10-17T12:00:00.000Z',
			now: new Date('2026-10-17T12:00:02.000Z'),
		}),
	)
	expect(result).toEqual({
		paused: true,
		consecutiveFailures: outboundConsecutiveFailurePauseThreshold,
	})
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		pausedAt: '2026-10-17T12:00:02.000Z',
		consecutiveFailures: outboundConsecutiveFailurePauseThreshold,
	})
	expect(consoleWarn).toHaveBeenCalledWith('email-outbound-delivery-paused', {
		consecutiveFailures: outboundConsecutiveFailurePauseThreshold,
		deliveryStatus: 'failed',
	})
})

test('superseded pending failure does not mutate the consecutive-failure counter', async () => {
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	await db
		.prepare(`UPDATE orgs SET email_outbound_consecutive_failures = 2`)
		.run()
	await db
		.prepare(
			`INSERT INTO email_outbound_failure_tracking (
				provider_event_id, user_id, delivery_status, created_at, applied_at
			) VALUES (?, ?, ?, ?, NULL)`,
		)
		.bind('event-old-failure', ownerId, 'failed', '2026-10-17T12:00:00.000Z')
		.run()

	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'failed',
				providerEventId: 'event-old-failure',
				eventTimestamp: '2026-10-17T12:00:00.000Z',
				// A newer delivered status already won on the message.
				messageDeliveryStatusAt: '2026-10-17T12:05:00.000Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 2 })

	const tracking = await db
		.prepare(
			`SELECT applied_at AS appliedAt
			 FROM email_outbound_failure_tracking
			 WHERE provider_event_id = ?`,
		)
		.bind('event-old-failure')
		.first<{ appliedAt: string | null }>()
	expect(tracking?.appliedAt).toEqual(expect.any(String))
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		consecutiveFailures: 2,
	})
})

test('supersession compares timestamps as instants across ISO forms', async () => {
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	await db
		.prepare(`UPDATE orgs SET email_outbound_consecutive_failures = 1`)
		.run()

	// Lexical compare would treat ...00Z as newer than ...00.500Z; instant
	// compare correctly keeps the later failure event countable.
	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'failed',
				providerEventId: 'event-ms-form',
				eventTimestamp: '2026-10-17T12:00:00.500Z',
				messageDeliveryStatusAt: '2026-10-17T12:00:00Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 2 })
})

test('older delivered event after newer watermark does not wipe failure counts', async () => {
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	await runEdge(
		applyOutboundConsecutiveFailureTracking({
			db,
			ownerId,
			deliveryStatus: 'delivered',
			providerEventId: 'event-delivered-newer',
			eventTimestamp: '2026-10-17T12:05:00.000Z',
		}),
	)
	await runEdge(
		applyOutboundConsecutiveFailureTracking({
			db,
			ownerId,
			deliveryStatus: 'failed',
			providerEventId: 'event-fail-after-newer-delivery',
			eventTimestamp: '2026-10-17T12:06:00.000Z',
		}),
	)
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		consecutiveFailures: 1,
	})

	// Stale older delivered must mark applied without clearing the count.
	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'delivered',
				providerEventId: 'event-delivered-older',
				eventTimestamp: '2026-10-17T12:00:00.000Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 1 })
})

test('older terminal event after delivered watermark does not re-increment', async () => {
	const db = await createOrgDb()
	const ownerId = ownerIdFromStored('org_user_1')

	await runEdge(
		applyOutboundConsecutiveFailureTracking({
			db,
			ownerId,
			deliveryStatus: 'failed',
			providerEventId: 'event-fail-early',
			eventTimestamp: '2026-10-17T12:00:00.000Z',
		}),
	)
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		consecutiveFailures: 1,
	})

	await runEdge(
		applyOutboundConsecutiveFailureTracking({
			db,
			ownerId,
			deliveryStatus: 'delivered',
			providerEventId: 'event-delivered-win',
			eventTimestamp: '2026-10-17T12:05:00.000Z',
			messageDeliveryStatusAt: '2026-10-17T12:05:00.000Z',
		}),
	)
	expect(
		await runEdge(loadOutboundDeliveryPause({ db, ownerId })),
	).toMatchObject({
		consecutiveFailures: 0,
	})

	// Simulate the race: an older bounce still holds a pending ledger row
	// and a stale messageDeliveryStatusAt snapshot from before delivered.
	await db
		.prepare(
			`INSERT INTO email_outbound_failure_tracking (
				provider_event_id, user_id, delivery_status, created_at, applied_at
			) VALUES (?, ?, ?, ?, NULL)`,
		)
		.bind(
			'event-old-bounce-race',
			ownerId,
			'bounced',
			'2026-10-17T12:00:00.000Z',
		)
		.run()

	expect(
		await runEdge(
			applyOutboundConsecutiveFailureTracking({
				db,
				ownerId,
				deliveryStatus: 'bounced',
				providerEventId: 'event-old-bounce-race',
				eventTimestamp: '2026-10-17T12:00:00.000Z',
				messageDeliveryStatusAt: '2026-10-17T12:00:00.000Z',
			}),
		),
	).toEqual({ paused: false, consecutiveFailures: 0 })

	const tracking = await db
		.prepare(
			`SELECT applied_at AS appliedAt
			 FROM email_outbound_failure_tracking
			 WHERE provider_event_id = ?`,
		)
		.bind('event-old-bounce-race')
		.first<{ appliedAt: string | null }>()
	expect(tracking?.appliedAt).toEqual(expect.any(String))
})
