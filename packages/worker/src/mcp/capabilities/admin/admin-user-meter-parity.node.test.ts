import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import {
	personIdFromStored,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import type * as AuditLog from '#worker/audit-log.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'

const mockModule = vi.hoisted(() => ({
	logAuditEvent: vi.fn<typeof AuditLog.logAuditEvent>(() =>
		Effect.succeed({ persisted: false, failedSinks: [] }),
	),
}))

vi.mock('#worker/audit-log.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof AuditLog>()
	return {
		...actual,
		logAuditEvent: (...args: Parameters<typeof AuditLog.logAuditEvent>) =>
			mockModule.logAuditEvent(...args),
	}
})

const { adminUserMeterParityCapability } =
	await import('./admin-user-meter-parity.ts')

const stableUserId = testStableUserIdFromEmail('parity-cap@example.com')

function createCapabilityTestDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			stable_user_id TEXT UNIQUE NOT NULL,
			personal_org_id TEXT,
			username TEXT NOT NULL,
			email TEXT NOT NULL,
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
		INSERT INTO users (stable_user_id, username, email)
		VALUES ('${stableUserId}', 'parity-cap', 'parity-cap@example.com');
		INSERT INTO orgs (id, slug, plan)
		VALUES ('${stableUserId}', 'parity-cap', 'free');
	`)
	return createD1FromSqlite(sqlite)
}

test('adminUserMeterParity returns null for missing users and omits lease secrets', async () => {
	const db = createCapabilityTestDb()
	const meter = createInMemoryUserMeterEnv()
	const meterStub = userMeterRpc({
		env: meter.env,
		userId: ownerIdFromStored(stableUserId),
	})
	// Seed one active authoritative write lease.
	await meterStub.acquireWriteLease({
		token: 'active-lease-xyz789',
		holder: 'some-holder-value',
		acquiredAt: '2026-08-01T09:00:00.000Z',
	})
	const ctx = {
		env: {
			APP_DB: db,
			// Jobs data lives in the jobs worker (ADR 0016); this test has none.
			// effect-migration: needs packages/worker/src/jobs/jobs-data.ts:jobsData convert service-binding Promises to Effects.
			JOBS: {
				sumJobsStorageBytesForUser: async () => 0,
			},
			...meter.env,
		} as unknown as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(
					testStableUserIdFromEmail('admin@example.com'),
				),
				email: 'admin@example.com',
				displayName: 'Admin',
				roles: ['admin'],
			},
		}),
	}

	const missing = await runCapabilityEffect(
		adminUserMeterParityCapability.handler(
			{
				stable_user_id: testStableUserIdFromEmail('missing@example.com'),
			},
			ctx,
		),
	)
	expect(missing).toEqual({ report: null })
	expect(mockModule.logAuditEvent).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'adminUserMeterParity',
			result: 'success',
			reason: `target_stable_user_id=${testStableUserIdFromEmail('missing@example.com')}`,
		}),
	)

	const present = await runCapabilityEffect(
		adminUserMeterParityCapability.handler(
			{ stable_user_id: stableUserId },
			ctx,
		),
	)
	expect(present.report?.stableUserId).toBe(stableUserId)
	expect(
		present.report?.daily.resources.every((row) => row.needsBootstrap),
	).toBe(true)
	expect(present.report?.deletion.deletingAtParity).toBe(true)
	expect(present.report?.deletion.activeLeaseCount).toBe(1)
	expect(mockModule.logAuditEvent).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'adminUserMeterParity',
			result: 'success',
			reason: `target_stable_user_id=${stableUserId}`,
		}),
	)
	const serialized = JSON.stringify(present)
	expect(serialized).not.toContain('active-lease-xyz789')
	expect(serialized).not.toContain('some-holder-value')
	expect(serialized).not.toContain('"token"')
	expect(serialized).not.toContain('"holder"')
})
