import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { backfillUnifiedPermissions } from './unified-permissions-backfill.ts'

test('large-org maintenance reaches staging and applies its first snapshot page', async () => {
	const fixtures = env as Env & {
		TEST_MIGRATIONS: D1Migration[]
		TEST_AUDIT_MIGRATIONS: D1Migration[]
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
			SELECT ?, 'member-' || i, CASE i WHEN 1 THEN 'owner' WHEN 2 THEN 'admin' ELSE 'member' END, ? FROM ids`)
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
			SELECT 'context-' || i, ?, 'member-1', 'context-' || i, '{}', 'thumbprint-' || i, ? FROM ids`)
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
		created_by_user_id: 'member-1',
		created_at: now,
	}))
	let triggerQueries = 0
	const snapshotBatches: number[] = []
	let nextBatchStagesSnapshots = false
	const testEnv = {
		AUDIT_DB: fixtures.AUDIT_DB,
		APP_DB: {
			prepare(sql: string) {
				if (sql.includes('FROM credential_mappings')) triggerQueries += 1
				if (sql.includes('INSERT INTO unified_permission_backfill_snapshots')) {
					nextBatchStagesSnapshots = true
				}
				return db.prepare(sql)
			},
			batch(statements: D1PreparedStatement[]) {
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
				async permissionBackfillInventory() {
					return files
				},
			}),
		},
		JOBS: {
			async listJobsForUser() {
				return jobs
			},
		},
	} as unknown as Env
	const dryRun = await backfillUnifiedPermissions({
		env: testEnv,
		orgId,
		mode: 'dry_run',
	})
	expect(triggerQueries).toBe(1250)
	expect(dryRun.planned).toBeGreaterThan(10_000)
	expect(snapshotBatches).toEqual([])

	const firstPage = await backfillUnifiedPermissions({
		env: testEnv,
		orgId,
		mode: 'apply',
	})
	expect(firstPage.planned).toBe(dryRun.planned)
	expect(firstPage.applied).toBe(25)
	expect(snapshotBatches).toEqual([Math.ceil(dryRun.planned / 25)])
	expect(firstPage.nextCursor).not.toBeNull()
	const resumed = await backfillUnifiedPermissions({
		env: testEnv,
		orgId,
		mode: 'apply',
		cursor: firstPage.nextCursor!,
	})
	expect(resumed.applied).toBe(25)
	expect(triggerQueries).toBe(2500)

	await db
		.prepare(`INSERT INTO user_oauth_apps
		(id, user_id, slug, provider, client_id, token_url, flow, created_at)
		VALUES ('connection-1', ?, 'synthetic', 'custom', 'client', 'https://example.invalid', 'confidential', ?)`)
		.bind(orgId, now)
		.run()
	await expect(
		backfillUnifiedPermissions({ env: testEnv, orgId, mode: 'dry_run' }),
	).rejects.toThrow(
		'Ambiguous resource in permission inventory: credential:connection-1',
	)
})
