import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { utcDayKey } from '@kody-internal/shared/date-keys.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { dailyEntitlementResources } from '#universal/plans.ts'
import type * as EntitlementsService from '#worker/entitlements/service.ts'

import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
const mockModule = vi.hoisted(() => ({
	/** Physical D1 payload recompute; the minimal test DB has no payload tables. */
	calculateUserD1StorageBytes: vi.fn<
		typeof EntitlementsService.calculateUserD1StorageBytes
	>(() => Effect.succeed(0)),
}))

vi.mock('#worker/entitlements/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof EntitlementsService>()
	return {
		...actual,
		calculateUserD1StorageBytes: (
			...args: Parameters<
				typeof EntitlementsService.calculateUserD1StorageBytes
			>
		) => mockModule.calculateUserD1StorageBytes(...args),
	}
})

const { loadAdminUserMeterParityReport } =
	await import('./user-meter-parity.ts')

const stableUserId = testStableUserIdFromEmail('parity@example.com')
const now = new Date('2026-08-01T12:00:00.000Z')
const day = utcDayKey(now)

function createParityTestDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			stable_user_id TEXT UNIQUE NOT NULL,
			personal_org_id TEXT,
			username TEXT NOT NULL,
			email TEXT NOT NULL,
			password_hash TEXT,
			deleting_at TEXT,
			deleted_at TEXT,
			created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
			updated_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
		);
		CREATE TABLE orgs (
			id TEXT PRIMARY KEY,
			slug TEXT NOT NULL,
			display_name TEXT,
			plan TEXT NOT NULL DEFAULT 'free',
			deleting_at TEXT,
			deleted_at TEXT,
			created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
			updated_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
		);
	`)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function insertUser(
	sqlite: DatabaseSync,
	input: { stableUserId: string; deletingAt?: string | null },
) {
	sqlite
		.prepare(
			`INSERT INTO users (
				stable_user_id, username, email, deleting_at
			) VALUES (?, ?, ?, ?)`,
		)
		.run(
			input.stableUserId,
			'parity-user',
			'parity@example.com',
			input.deletingAt ?? null,
		)
}

async function initializeDailyCounters(input: {
	meter: ReturnType<typeof createInMemoryUserMeterEnv>
	counts: Record<(typeof dailyEntitlementResources)[number], number>
}) {
	const meter = userMeterRpc({
		env: input.meter.env,
		userId: ownerIdFromStored(stableUserId),
	})
	for (const resource of dailyEntitlementResources) {
		await meter.initialize({
			resource,
			day,
			count: input.counts[resource],
			updatedAt: now.toISOString(),
		})
	}
}

function assertNoLeaseSecrets(value: unknown) {
	const serialized = JSON.stringify(value)
	expect(serialized).not.toContain('"token"')
	expect(serialized).not.toContain('"holder"')
}

test('loadAdminUserMeterParityReport verifies daily, storage, and deletion state without liveness D1 tables', async () => {
	const { sqlite, db } = createParityTestDb()
	const meter = createInMemoryUserMeterEnv()
	const meterStub = userMeterRpc({
		env: meter.env,
		userId: ownerIdFromStored(stableUserId),
	})
	insertUser(sqlite, { stableUserId })
	mockModule.calculateUserD1StorageBytes.mockReturnValue(Effect.succeed(4096))
	await initializeDailyCounters({
		meter,
		counts: {
			email_sends_per_day: 3,
			email_receives_per_day: 5,
			execute_unique_workers_per_day: 11,
			outbound_fetches_per_day: 7,
			job_runs_per_day: 0,
			automation_invocations_per_day: 0,
		},
	})
	await meterStub.initializeStorageBytes({
		bytes: 4096,
		updatedAt: now.toISOString(),
	})
	await meterStub.acquireWriteLease({
		token: 'active-lease-abc123',
		holder: 'holder-xyz789',
		acquiredAt: '2026-08-01T09:00:00.000Z',
	})

	const report = await runEdge(
		loadAdminUserMeterParityReport({
			db,
			env: meter.env,
			stableUserId,
			now,
		}),
	)
	expect(report).toMatchObject({
		generatedAt: now.toISOString(),
		stableUserId,
		daily: { day },
		storage: {
			d1Bytes: 4096,
			meterBytes: 4096,
			needsBootstrap: false,
			delta: 0,
			parity: true,
		},
		deletion: {
			d1DeletingAt: null,
			meterDeletingAt: null,
			deletingAtParity: true,
			activeLeaseCount: 1,
		},
	})
	expect(
		report?.daily.resources.map((row) => [row.resource, row.meterCount]),
	).toEqual([
		['email_sends_per_day', 3],
		['email_receives_per_day', 5],
		['execute_unique_workers_per_day', 11],
		['outbound_fetches_per_day', 7],
		['job_runs_per_day', 0],
		['automation_invocations_per_day', 0],
	])
	assertNoLeaseSecrets(report)
})

test('loadAdminUserMeterParityReport surfaces bootstrap and tombstone mismatch without writing meter state', async () => {
	const { sqlite, db } = createParityTestDb()
	const meter = createInMemoryUserMeterEnv()
	const meterStub = userMeterRpc({
		env: meter.env,
		userId: ownerIdFromStored(stableUserId),
	})
	insertUser(sqlite, {
		stableUserId,
		deletingAt: '2026-08-01T08:00:00.000Z',
	})
	mockModule.calculateUserD1StorageBytes.mockReturnValue(Effect.succeed(100))
	await meterStub.initialize({
		resource: 'email_sends_per_day',
		day,
		count: 2,
		updatedAt: now.toISOString(),
	})

	const report = await runEdge(
		loadAdminUserMeterParityReport({
			db,
			env: meter.env,
			stableUserId,
			now,
		}),
	)
	expect(
		report?.daily.resources.find(
			(row) => row.resource === 'email_receives_per_day',
		),
	).toEqual({
		resource: 'email_receives_per_day',
		meterCount: null,
		needsBootstrap: true,
	})
	expect(report?.storage).toEqual({
		d1Bytes: 100,
		meterBytes: null,
		needsBootstrap: true,
		delta: null,
		parity: false,
	})
	expect(report?.deletion).toEqual({
		d1DeletingAt: '2026-08-01T08:00:00.000Z',
		meterDeletingAt: null,
		deletingAtParity: false,
		activeLeaseCount: 0,
	})
	expect(await meterStub.readStorageBytes()).toEqual({
		outcome: 'needs_bootstrap',
	})
})

test('loadAdminUserMeterParityReport returns null for missing users', async () => {
	const { db } = createParityTestDb()
	const meter = createInMemoryUserMeterEnv()
	await expect(
		runEdge(
			loadAdminUserMeterParityReport({
				db,
				env: meter.env,
				stableUserId: testStableUserIdFromEmail('missing@example.com'),
				now,
			}),
		),
	).resolves.toBeNull()
})

test('loadAdminUserMeterParityReport accepts a team org owner id', async () => {
	const teamOrgId = testStableUserIdFromEmail('team-org@example.com')
	const { sqlite, db } = createParityTestDb()
	const meter = createInMemoryUserMeterEnv()
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, plan) VALUES (?, ?, ?, ?)`,
		)
		.run(teamOrgId, 'acme', 'Acme', 'pro')
	mockModule.calculateUserD1StorageBytes.mockReturnValue(Effect.succeed(0))

	const report = await runEdge(
		loadAdminUserMeterParityReport({
			db,
			env: meter.env,
			stableUserId: teamOrgId,
			now,
		}),
	)
	expect(report?.stableUserId).toBe(teamOrgId)
	expect(report?.deletion).toMatchObject({
		d1DeletingAt: null,
		deletingAtParity: true,
	})
})
