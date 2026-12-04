import { DatabaseSync } from 'node:sqlite'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { insertEnablement } from '#worker/enablements/repo.ts'
import {
	recordOrgAuditEvent,
	orgAuditWriterForPerson,
} from '#worker/orgs/org-audit.ts'
import { insertTestUser } from '#worker/test-support/account-export.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	backfillUnifiedPermissions,
	verifyUnifiedPermissions,
} from './unified-permissions-backfill.ts'

test('dry run and apply use authoritative inventories; reruns and cross-org grants are fenced', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const jobsSqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		jobsSqlite,
		new URL('../../../jobs-worker/migrations/', import.meta.url),
	)
	const auditDb = createAuditTestDb()
	const now = '2026-01-01T00:00:00.000Z'
	const orgId = ownerIdFromStored('org-test')
	const other = 'org-unrelated'
	const owner = personIdFromStored('person-owner')
	const admin = personIdFromStored('person-admin')
	const creator = personIdFromStored('person-creator')
	for (const id of [orgId, other]) {
		sqlite
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
			)
			.run(id, id, now, now)
	}
	for (const [i, [id, role]] of [
		[owner, 'owner'],
		[admin, 'admin'],
		[creator, 'member'],
	].entries()) {
		insertTestUser(sqlite, { id: i + 1, username: id!, stableUserId: id! })
		sqlite
			.prepare(
				'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
			)
			.run(orgId, id!, role!, now)
	}
	sqlite
		.prepare(
			'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
		)
		.run(other, admin, 'owner', now)
	for (const [id, pkg] of [
		[orgId, 'package-test'],
		[other, 'package-other'],
	]) {
		sqlite
			.prepare(`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			VALUES (?, ?, ?, ?, '', ?)`)
			.run(pkg!, id!, pkg!, pkg!, pkg!)
	}
	jobsSqlite
		.prepare(`INSERT INTO jobs (
		id, user_id, created_by_user_id, name, source_id, storage_id, schedule_json,
		timezone, caller_context_json, created_at, updated_at, next_run_at
	) VALUES ('job-from-jobs', ?, ?, 'daily', 'src-1', 'job:daily', '{}', 'UTC', '{}', ?, ?, ?)`)
		.run(orgId, creator, now, now, now)
	const env = {
		APP_DB: db,
		AUDIT_DB: auditDb,
		JOBS: createD1JobsStore(createD1FromSqlite(jobsSqlite)),
		FILE_STORE: {
			idFromName: (name: string) => name,
			get: () => ({
				async permissionBackfillInventory(id: string) {
					return id === orgId ? [{ id: 'file-from-do', creator }] : []
				},
			}),
		},
	} as unknown as Env
	await recordOrgAuditEvent(orgAuditWriterForPerson(env, { userId: creator }), {
		orgId,
		action: 'package.published',
		resourceType: 'package',
		resourceId: 'package-test',
		details: { firstPublish: true },
	})
	await insertEnablement({
		db,
		enablement: {
			orgId,
			packageId: 'package-test',
			triggerKind: 'cron',
			instanceId: 'job-from-jobs',
			triggerName: 'daily',
			enablerUserId: admin,
			origin: 'migrated',
		},
	})
	const verify = () => verifyUnifiedPermissions({ env, orgId })
	const grants = () => sqlite.prepare('SELECT * FROM grants ORDER BY id').all()
	const epoch = () =>
		sqlite.prepare('SELECT access_epoch FROM orgs WHERE id = ?').get(orgId)
	const run = (mode: 'apply' | 'dry_run') =>
		backfillUnifiedPermissions({ env, orgId, mode })
	const beforeEpoch = epoch()
	const dry = await run('dry_run')
	expect(dry).toMatchObject({
		planned: 9,
		written: 0,
		applied: 0,
		nextCursor: null,
	})
	expect(grants()).toEqual([])
	expect(epoch()).toEqual(beforeEpoch)
	expect((await verify()).enablements).toMatchObject([{ eligible: false }])
	expect((await verify()).failures).not.toEqual([])
	expect(sqlite.prepare('SELECT * FROM access_cache').all()).toEqual([])
	expect(await run('apply')).toMatchObject({ applied: 9, nextCursor: null })
	const written = grants()
	expect(written).toHaveLength(9)
	expect(written).toEqual(
		written.map(() =>
			expect.objectContaining({
				org_id: orgId,
				backfill_source: 'unified-resource-permissions',
			}),
		),
	)
	expect(written).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				resource_id: 'file-from-do',
				subject_id: creator,
			}),
			expect.objectContaining({
				resource_id: 'job-from-jobs',
				subject_id: admin,
			}),
			expect.objectContaining({
				resource_id: 'package-test',
				subject_id: creator,
			}),
		]),
	)
	const nextEpoch = epoch()
	expect(nextEpoch).not.toEqual(beforeEpoch)
	expect(await run('apply')).toMatchObject({ applied: 0, written: 9 })
	expect(grants()).toEqual(written)
	expect(epoch()).toEqual(nextEpoch)
	expect(
		await auditDb
			.prepare(
				`SELECT count(*) AS count FROM org_audit_events WHERE org_id = ? AND action = 'grant.created'`,
			)
			.bind(orgId)
			.first(),
	).toEqual({ count: 9 })
	expect(await verify()).toMatchObject({
		failures: [],
		enablements: [{ eligible: true, enablerUserId: admin }],
	})
	expect(sqlite.prepare('SELECT * FROM access_cache').all()).toEqual([])
})
