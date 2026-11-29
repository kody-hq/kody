import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type * as AuditLog from '#worker/audit-log.ts'
import type * as RunRecordsService from '#worker/run-records/service.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const mockModule = vi.hoisted(() => ({
	logAuditEvent: vi.fn<typeof AuditLog.logAuditEvent>(() =>
		Effect.succeed({ persisted: false, failedSinks: [] }),
	),
	inspectRunLogSqlBilling: vi.fn(),
	loadAdminUserByTarget: vi.fn(),
}))

vi.mock('#worker/audit-log.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof AuditLog>()
	return {
		...actual,
		logAuditEvent: (...args: Parameters<typeof AuditLog.logAuditEvent>) =>
			mockModule.logAuditEvent(...args),
	}
})

vi.mock('#worker/run-records/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof RunRecordsService>()
	return {
		...actual,
		inspectRunLogSqlBilling: (...args: Array<unknown>) =>
			mockModule.inspectRunLogSqlBilling(...args),
	}
})

vi.mock('#worker/admin/users-data.ts', () => ({
	loadAdminUserByTarget: (...args: Array<unknown>) =>
		mockModule.loadAdminUserByTarget(...args),
}))

const { adminRunLogSqlBillingCapability } =
	await import('./admin-run-log-sql-billing.ts')

const targetStableUserId = testStableUserIdFromEmail('kent@example.com')
const adminStableUserId = testStableUserIdFromEmail('admin@example.com')

function inspectionFixture() {
	return {
		schemaVersion: 1,
		billing: {
			databaseSize: 4096,
			since: '2026-01-01T00:00:00.000Z',
			rowsReadTotal: 12,
			rowsWrittenTotal: 3,
			statements: [
				{
					sql: 'SELECT ?',
					rowsRead: 12,
					rowsWritten: 0,
					calls: 1,
					maxRowsRead: 12,
				},
			],
		},
		runLogsIndexes: [
			{
				seq: 0,
				name: 'idx',
				unique: true,
				origin: 'pk',
				partial: false,
			},
		],
		runLogsColumns: [
			{
				cid: 0,
				name: 'id',
				type: 'TEXT',
				notnull: true,
				dfltValue: null,
				pk: 1,
			},
		],
		tableCounts: {
			runs: 2,
			runLogs: 4,
			packageInvocationLedger: 0,
			workflowProjections: 1,
		},
		runCount: { meta: 2, actual: 2, matches: true },
		explainRunLogsDeleteByRunId: [{ id: 1, parent: 0, detail: 'SCAN t' }],
		explainRunLogsSelectByRunId: [{ id: 1, parent: 0, detail: 'SCAN t' }],
	}
}

function createCtx(roles: Array<'admin' | 'user'>) {
	return {
		env: { APP_DB: {} } as unknown as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(
					roles.includes('admin') ? adminStableUserId : targetStableUserId,
				),
				email: roles.includes('admin')
					? 'admin@example.com'
					: 'kent@example.com',
				displayName: 'Caller',
				roles,
			},
		}),
	}
}

test('adminRunLogSqlBilling is admin-only and returns content-free schema stats', async () => {
	const userCtx = createCtx(['user'])
	await expect(
		runCapabilityEffect(
			adminRunLogSqlBillingCapability.handler(
				{ username: 'kentcdodds' },
				userCtx,
			),
		),
	).rejects.toThrow('lacks required role "admin"')
	expect(mockModule.inspectRunLogSqlBilling).not.toHaveBeenCalled()

	const ctx = createCtx(['admin'])
	mockModule.loadAdminUserByTarget.mockReturnValueOnce(Effect.succeed(null))
	const missing = await runCapabilityEffect(
		adminRunLogSqlBillingCapability.handler({ username: 'missing' }, ctx),
	)
	expect(missing).toEqual({ report: null })
	expect(mockModule.inspectRunLogSqlBilling).not.toHaveBeenCalled()
	expect(mockModule.logAuditEvent).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'adminRunLogSqlBilling',
			result: 'success',
			reason: 'user_not_found',
		}),
	)

	mockModule.loadAdminUserByTarget.mockReturnValueOnce(
		Effect.succeed({
			stableUserId: targetStableUserId,
			username: 'kentcdodds',
			email: 'kent@example.com',
		}),
	)
	mockModule.inspectRunLogSqlBilling.mockReturnValueOnce(
		Effect.succeed(inspectionFixture()),
	)
	const present = await runCapabilityEffect(
		adminRunLogSqlBillingCapability.handler({ username: 'kentcdodds' }, ctx),
	)
	expect(mockModule.loadAdminUserByTarget).toHaveBeenCalledWith(
		ctx.env.APP_DB,
		{
			username: 'kentcdodds',
		},
	)
	expect(mockModule.inspectRunLogSqlBilling).toHaveBeenCalledWith({
		env: ctx.env,
		userId: targetStableUserId,
	})
	expect(present.report).toMatchObject({
		stableUserId: targetStableUserId,
		username: 'kentcdodds',
		billing: { rowsReadTotal: 12, rowsWrittenTotal: 3 },
		tableCounts: { runs: 2, runLogs: 4 },
		runCount: { matches: true },
	})
	expect(mockModule.logAuditEvent).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'adminRunLogSqlBilling',
			result: 'success',
			reason: `target_stable_user_id=${targetStableUserId}`,
		}),
	)
	expect(JSON.stringify(present)).not.toContain('kent@example.com')
})
