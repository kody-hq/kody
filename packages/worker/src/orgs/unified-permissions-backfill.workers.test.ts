import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { startOrResumeBackfill } from './unified-permission-backfill-ledger.ts'
import {
	applyNextUnifiedPermissionPage,
	pageUnifiedPermissionInventory,
	stageNextUnifiedPermissionInventory,
} from './unified-permissions-backfill.ts'

test('large-org inventory and grant application stay within per-page bounds', async () => {
	const fixtures = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	const db = fixtures.APP_DB
	await Promise.all([
		applyD1Migrations(db, fixtures.TEST_MIGRATIONS),
		applyD1Migrations(fixtures.AUDIT_DB!, fixtures.TEST_AUDIT_MIGRATIONS),
	])
	const orgId = 'synthetic-large-org'
	const now = '2025-01-01T00:00:00.000Z'
	const series =
		'WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < ?)'
	await db.batch([
		db
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?1, ?1, ?2, ?2)',
			)
			.bind(orgId, now),
		db
			.prepare(`${series}
			INSERT INTO users (username, email, password_hash, stable_user_id)
			SELECT 'member-' || i, 'member-' || i || '@example.invalid', '', 'member-' || i FROM ids`)
			.bind(1000),
		db
			.prepare(`${series}
			INSERT INTO org_memberships (org_id, user_id, role, created_at)
			SELECT ?, 'member-' || i, CASE WHEN i = 1 THEN 'owner' WHEN i <= 15 THEN 'admin' ELSE 'member' END, ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`INSERT INTO unified_permission_cutover_members (org_id, user_id, role)
			SELECT org_id, user_id, role FROM org_memberships WHERE org_id = ? AND role IN ('owner', 'admin')`)
			.bind(orgId),
		db
			.prepare(`${series}
			INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, created_at)
			SELECT 'package-' || i, ?, 'package-' || i, 'package-' || i, '', 'source-' || i, ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO mcp_server_settings (id, user_id, name, url, created_at)
			SELECT 'connection-' || i, ?, 'connection-' || i, 'https://example.invalid', ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO mcp_memories (id, user_id, subject, summary, created_at)
			SELECT 'memory-' || i, ?, 'subject', 'summary', ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO execution_contexts (id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at)
			SELECT 'context-' || i, ?, 'member-1000', 'context-' || i, '{}', 'thumbprint-' || i, ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO enablements (id, org_id, package_id, trigger_kind, trigger_name, instance_id, enabler_user_id, origin, enabled_at, updated_at)
			SELECT 'enablement-' || i, ?2, 'package-' || ((i - 1) % 1000 + 1), 'cron', 'trigger-' || i, 'job-' || i, 'member-1', 'migrated', ?3, ?3 FROM ids`)
			.bind(1250, orgId, now),
	])

	const files = Array.from({ length: 1000 }, (_, i) => ({
		id: `file-${i + 1}`,
		creator: 'member-1',
		createdAt: now,
	}))
	const jobs = Array.from({ length: 1250 }, (_, i) => ({
		id: `job-${i + 1}`,
		creator: 'member-1',
		createdAt: now,
	}))
	let triggerQueries = 0
	const snapshotBatches: Array<number> = []
	let nextBatchStagesSnapshots = false
	const testEnv = {
		AUDIT_DB: fixtures.AUDIT_DB,
		APP_DB: {
			prepare(sql: string) {
				if (sql.includes('FROM credential_mappings')) triggerQueries += 1
				if (sql.includes('INSERT INTO unified_permission_backfill_inventory')) {
					nextBatchStagesSnapshots = true
				}
				return db.prepare(sql)
			},
			batch(statements: Array<D1PreparedStatement>) {
				if (nextBatchStagesSnapshots) {
					snapshotBatches.push(statements.length)
					nextBatchStagesSnapshots = false
				}
				return db.batch(statements)
			},
		},
		FILE_STORE: {
			idFromName: (name: string) => name,
			get: () => ({
				async permissionBackfillInventoryPage(
					_orgId: string,
					after: string | null,
					limit: number,
				) {
					const remaining = files
						.toSorted((a, b) => (a.id < b.id ? -1 : 1))
						.filter((f) => f.id > (after ?? ''))
					const resources = remaining.slice(0, limit)
					return {
						resources,
						nextCursor: remaining.length > limit ? resources.at(-1)!.id : null,
					}
				},
			}),
		},
		JOBS: {
			async listJobPermissionInventory({
				afterId,
				limit,
			}: {
				afterId: string | null
				limit: number
			}) {
				return jobs
					.toSorted((a, b) => (a.id < b.id ? -1 : 1))
					.filter((j) => j.id > (afterId ?? ''))
					.slice(0, limit)
			},
		},
	} as unknown as Env
	const inventoryFirst = await pageUnifiedPermissionInventory(testEnv, orgId)
	expect(inventoryFirst.resources).toHaveLength(25)
	expect(inventoryFirst.next).toEqual({
		source: 0,
		after: inventoryFirst.resources.at(-1)!.id,
	})
	const inventoryNext = await pageUnifiedPermissionInventory(
		testEnv,
		orgId,
		inventoryFirst.next!,
	)
	expect(inventoryNext.resources).toHaveLength(25)
	expect(inventoryNext.resources[0]!.id > inventoryFirst.next!.after!).toBe(
		true,
	)
	const progress = await startOrResumeBackfill({
		db,
		orgId,
		workflowId: 'inventory-fixture',
	})
	expect(progress).not.toBeNull()
	const staged = await stageNextUnifiedPermissionInventory(testEnv, progress!)
	expect(staged).toMatchObject({
		phase: 'inventory',
		sequence: 1,
		cursor_json: JSON.stringify(inventoryFirst.next),
	})
	let current = staged!
	while (current.phase === 'inventory')
		current = (await stageNextUnifiedPermissionInventory(testEnv, current))!
	expect(snapshotBatches.length).toBeGreaterThan(200)
	expect(Math.max(...snapshotBatches)).toBe(26)
	expect(triggerQueries).toBe(0)
	for (let i = 0; i < 1000; i++) {
		current = (await applyNextUnifiedPermissionPage(testEnv, current))!
		expect(current).toMatchObject({ planned: 0, applied: 0, phase: 'apply' })
		expect(JSON.parse(current.cursor_json!)).toMatchObject({
			type: 'credential',
			afterMember: null,
		})
	}
	const firstApply = (await applyNextUnifiedPermissionPage(testEnv, current))!
	expect(firstApply).toMatchObject({ planned: 8, applied: 8, phase: 'apply' })
	expect(JSON.parse(firstApply.cursor_json!)).toMatchObject({
		type: 'execution_context',
	})
	const secondApply = (await applyNextUnifiedPermissionPage(
		testEnv,
		firstApply,
	))!
	expect(secondApply).toMatchObject({
		planned: 15,
		applied: 15,
		phase: 'apply',
	})
})
