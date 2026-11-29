import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import {
	personIdFromStored,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import type * as AuditLog from '#worker/audit-log.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { markAccountDeleting } from '#worker/account/deletion-state.ts'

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

const { adminAccountDeletionAbortCapability } =
	await import('./admin-account-deletion-abort.ts')

const stableUserId = testStableUserIdFromEmail('abort-fence@example.com')
const abortReason = 'Leftover fence after a failed brand-new account delete.'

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
		INSERT INTO users (stable_user_id, username, email)
		VALUES ('${stableUserId}', 'abort-fence', 'abort-fence@example.com');
	`)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function createAdminContext(
	db: D1Database,
	meterEnv: ReturnType<typeof createInMemoryUserMeterEnv>['env'],
) {
	return {
		env: {
			APP_DB: db,
			...meterEnv,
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
}

test('adminAccountDeletionAbort clears D1 and UserMeter fences', async () => {
	const { sqlite, db } = createCapabilityTestDb()
	const meter = createInMemoryUserMeterEnv()
	const meterStub = userMeterRpc({
		env: meter.env,
		userId: ownerIdFromStored(stableUserId),
	})
	const ctx = createAdminContext(db, meter.env)

	await runCapabilityEffect(
		markAccountDeleting({
			db,
			dbUserId: 1,
			now: new Date('2026-08-31T15:22:12.000Z'),
			env: meter.env,
		}),
	)
	expect(
		sqlite.prepare(`SELECT deleting_at FROM users WHERE id = 1`).get(),
	).toEqual({ deleting_at: '2026-08-31 15:22:12' })
	expect(await meterStub.readDeletionState()).toEqual({
		deletingAt: '2026-08-31 15:22:12',
	})

	const result = await runCapabilityEffect(
		adminAccountDeletionAbortCapability.handler(
			{
				stable_user_id: stableUserId,
				reason: abortReason,
			},
			ctx,
		),
	)
	expect(result).toEqual({ aborted: true })
	expect(
		sqlite.prepare(`SELECT deleting_at FROM users WHERE id = 1`).get(),
	).toEqual({ deleting_at: null })
	expect(await meterStub.readDeletionState()).toEqual({ deletingAt: null })
	expect(mockModule.logAuditEvent).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'adminAccountDeletionAbort',
			result: 'success',
			reason: `target_stable_user_id=${stableUserId};reason=${abortReason}`,
		}),
	)
})

test('adminAccountDeletionAbort fails closed for an unknown user', async () => {
	const { db } = createCapabilityTestDb()
	const meter = createInMemoryUserMeterEnv()
	const ctx = createAdminContext(db, meter.env)
	const missingUserId = testStableUserIdFromEmail('missing@example.com')

	await expect(
		runCapabilityEffect(
			adminAccountDeletionAbortCapability.handler(
				{
					stable_user_id: missingUserId,
					reason: abortReason,
				},
				ctx,
			),
		),
	).rejects.toSatisfy(
		(error: unknown) =>
			error instanceof McpCallerError && error.message === 'User not found.',
	)
	expect(mockModule.logAuditEvent).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'adminAccountDeletionAbort',
			result: 'failure',
			reason: 'User not found.',
		}),
	)
})
