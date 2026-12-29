import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { auditEventSummaries } from '#worker/test-support/audit-log-spy.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { adminInsightsGetCapability } from './admin-insights-get.ts'
const load = vi.hoisted(() => vi.fn())
vi.mock('#worker/admin/admin-insights-data.ts', () => ({
	loadAdminInsightsData: load,
}))
function createMigratedDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function createContext(roles: Array<string>, db: D1Database) {
	const adminStableUserId = testStableUserIdFromEmail('admin@example.com')
	return {
		env: { APP_DB: db } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored(adminStableUserId),
				email: 'admin@example.com',
				displayName: 'admin',
				roles,
			},
		}),
	}
}

test('requires both admin caller and active viewer before reading the cached report', async () => {
	const { sqlite, db } = createMigratedDb()
	const viewerUserId = testStableUserIdFromEmail('viewer@example.com')
	sqlite.exec(
		`INSERT INTO users(username,email,stable_user_id,password_hash) VALUES ('viewer','viewer@example.com',${quoteSqlString(viewerUserId)},'x')`,
	)
	const read = (role: string) =>
		adminInsightsGetCapability.handler(
			{ viewerUserId },
			createContext([role], db),
		)
	await expect(read('user')).rejects.toThrow('lacks required role')
	await expect(read('admin')).rejects.toThrow('Admin access required')
	expect(load).not.toHaveBeenCalled()
	sqlite.exec(
		`INSERT INTO user_roles(user_id,role_id) SELECT users.id,roles.id FROM users,roles WHERE users.username='viewer' AND roles.name='admin'`,
	)
	load.mockResolvedValueOnce({
		ok: true,
		generatedAt: '2026-07-15T00:00:00Z',
		totals: { users: 100 },
		signupsByWeek: [],
		activationWeeks: [{ signups: 20 }],
		activation: {},
		onboardingFunnel: {},
		launchSignals: {},
		plans: [],
		usageByMonth: [],
		topRuntimeDurationConsumers: [],
		topEventCountConsumers: [],
		topDurationConsumersByMetric: [],
		entitlementPressure: [],
		workflowStatuses: [],
		jobHealth: {},
		packageErrorRate: {},
		runLogCompleteness: {},
		emailByDay: [],
		emailDeliveryByDay: [],
		authByDay: [],
		authByCategory: [],
		authHeatmap: [],
		dynamicWorkerCost: {},
		cloudflareBill: {},
		unlistedField: 'private',
	})
	const report = await read('admin')
	expect(report.activationWeeks).toEqual([{ signups: 20 }])
	expect(report).not.toHaveProperty('unlistedField')
	expect(auditEventSummaries()).toContain('adminInsightsGet:success')
	sqlite.exec(
		"UPDATE users SET suspended_at = CURRENT_TIMESTAMP WHERE username='viewer'",
	)
	await expect(read('admin')).rejects.toThrow('Admin access required')
	expect(load).toHaveBeenCalledTimes(1)
	expect(auditEventSummaries()).toContain('adminInsightsGet:failure')
	sqlite.close()
})
