import { DatabaseSync } from 'node:sqlite'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import * as needsClosure from '#worker/credentials/credential-needs-closure.ts'
import * as stampPresence from '#worker/credentials/credential-stamp-presence.ts'
import { insertEnablement } from '#worker/enablements/repo.ts'
import { buildPackageJobId } from '#worker/jobs/package-job-id.ts'
import {
	recordOrgAuditEvent,
	orgAuditWriterForPerson,
} from '#worker/orgs/org-audit.ts'
import { insertTestUser } from '#worker/test-support/account-export.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	applyNextUnifiedPermissionPage,
	stageNextUnifiedPermissionInventory,
	verifyNextUnifiedPermissionPage,
} from './unified-permissions-backfill.ts'
import {
	markBackfillFailed,
	startOrResumeBackfill,
} from './unified-permission-backfill-ledger.ts'
import { readUnifiedPermissionCoverage } from './unified-permission-coverage.ts'

const migrations = new URL('../../migrations/', import.meta.url)
test('inventory, apply, and verification resume without writing duplicate grants', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrations)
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
	for (const id of [orgId, other, owner]) {
		sqlite
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
			)
			.run(id, id, now, now)
	}
	sqlite
		.prepare(
			'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
		)
		.run(owner, owner, 'owner', now)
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
	const insertJob = jobsSqlite.prepare(`INSERT INTO jobs (
		id, user_id, created_by_user_id, name, source_id, storage_id, schedule_json,
		timezone, caller_context_json, created_at, updated_at, next_run_at
	) VALUES (?, ?, ?, 'daily', 'src-1', ?, '{"type":"interval","every":"1d"}', 'UTC', ?, ?, ?, ?)`)
	const insertOwnedJob = (
		id: string,
		ownerId: string,
		person: string | null,
		context: object = {},
	) =>
		insertJob.run(
			id,
			ownerId,
			person,
			id,
			JSON.stringify(context),
			now,
			now,
			now,
		)
	insertOwnedJob('job-from-jobs', orgId, creator)
	const packageJob = buildPackageJobId('package-test', 'daily')
	const profileJob = buildPackageJobId('package-test', 'profile-daily')
	insertOwnedJob(packageJob, orgId, creator, {
		storageContext: { packageId: 'package-test' },
	})
	insertOwnedJob(profileJob, orgId, null, {
		storageContext: { packageId: 'package-test' },
	})
	insertOwnedJob('job-legacy-owner', orgId, null)
	insertOwnedJob('job-owned-elsewhere', other, creator, {
		storageContext: { packageId: 'package-test' },
	})
	insertOwnedJob('job-person-owned', owner, null)
	sqlite
		.prepare(`INSERT INTO execution_contexts
		(id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at)
		VALUES ('context', ?, ?, 'context', '{}', 'thumbprint', ?),
		       ('member-context', ?, ?, 'member-context', '{}', 'member-thumbprint', ?)`)
		.run(orgId, owner, now, orgId, creator, now)
	sqlite
		.prepare(`INSERT INTO machine_capabilities
		(id, context_id, org_id, operator_user_id, kind, name, created_at, updated_at)
		VALUES ('operator-shell', 'context', ?, ?, 'shell', 'shell', ?, ?)`)
		.run(orgId, owner, now, now)
	sqlite
		.prepare(`INSERT INTO email_inboxes (id, user_id, name, created_at, updated_at)
		VALUES ('inbox', ?, 'inbox', ?, ?)`)
		.run(orgId, now, now)
	const addOauthApp = sqlite.prepare(`INSERT INTO user_oauth_apps
		(id, user_id, slug, provider, client_id, token_url, flow, deleted_at)
		VALUES (?, ?, ?, 'custom', 'client', 'https://example.com/token', 'confidential', ?)`)
	addOauthApp.run('oauth-org', orgId, 'oauth-org', null)
	addOauthApp.run('oauth-removed', orgId, 'oauth-removed', now)
	addOauthApp.run('oauth-other', other, 'oauth-other', null)
	const inventoryCalls: Array<string> = []
	const env = {
		APP_DB: db,
		AUDIT_DB: auditDb,
		JOBS: createD1JobsStore(createD1FromSqlite(jobsSqlite)),
		FILE_STORE: {
			idFromName: (name: string) => name,
			get: () => ({
				async permissionBackfillInventoryPage(id: string) {
					inventoryCalls.push(id)
					const resources =
						id === orgId
							? [
									{ id: 'file-from-do', creator, createdAt: now },
									...Array.from({ length: 7 }, (_, index) => ({
										id: `file-${index}`,
										creator,
										createdAt: now,
									})),
								]
							: []
					return { resources, nextCursor: null }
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
	await recordOrgAuditEvent(orgAuditWriterForPerson(env, { userId: creator }), {
		orgId,
		action: 'job.created',
		resourceType: 'job',
		resourceId: profileJob,
	})
	const profileEnablement = await insertEnablement({
		db,
		enablement: {
			orgId,
			packageId: 'package-test',
			triggerKind: 'cron',
			instanceId: profileJob,
			triggerName: 'profile-daily',
			enablerUserId: creator,
			enablerProfileId: 'profile-test',
			origin: 'migrated',
		},
	})
	sqlite
		.prepare("UPDATE enablements SET state = 'off' WHERE id = ?")
		.run(profileEnablement.id)
	const enablement = await insertEnablement({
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
	sqlite.exec(`INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES ('bucket', 'org-test', 'user', '');
		INSERT INTO secret_entries (id, bucket_id, name, encrypted_value, provider)
		VALUES ('credential-test', 'bucket', 'chat', 'non-empty-fixture', 'slack');`)
	const needs = vi
		.spyOn(needsClosure, 'loadPublishedCredentialNeeds')
		.mockResolvedValue([
			{
				key: 'chat',
				kind: 'secret',
				provider: 'slack',
				description: 'Chat',
				multiple: false,
				supplier: 'executor',
			},
		])
	const stamp = vi
		.spyOn(stampPresence, 'packageCarriesCredentialStamp')
		.mockResolvedValue(true)
	await recordOrgAuditEvent(orgAuditWriterForPerson(env, { userId: admin }), {
		orgId,
		action: 'credential.resolve',
		resourceType: 'secret',
		resourceId: 'credential-test',
		details: { enablementId: enablement.id },
	})
	sqlite
		.prepare(`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, person_user_id, enablement_id, credential_ids_json, created_at, updated_at)
		VALUES ('mapping', ?, 'package-test', 'chat', 'enablement', ?, ?, '["credential-test"]', ?, ?)`)
		.run(orgId, admin, enablement.id, now, now)
	sqlite
		.prepare(
			"UPDATE org_memberships SET role = 'admin' WHERE org_id = ? AND user_id = ?",
		)
		.run(orgId, creator)
	const start = (workflowId: string) =>
		startOrResumeBackfill({ db, orgId, workflowId })
	let progress = (await start('first'))!
	while (progress.phase === 'inventory')
		progress = (await stageNextUnifiedPermissionInventory(env, progress))!
	expect(inventoryCalls).toEqual([orgId])
	expect(sqlite.prepare('SELECT * FROM grants').all()).toEqual([])
	const firstPage = progress
	progress = (await applyNextUnifiedPermissionPage(env, progress))!
	expect(await applyNextUnifiedPermissionPage(env, firstPage)).toBeNull()
	await markBackfillFailed(db, progress)
	expect(await start('resume')).toMatchObject({
		cursor_json: progress.cursor_json,
		sequence: progress.sequence,
		workflow_id: 'resume',
	})
	progress = (await start('resume'))!
	while (progress.phase === 'apply')
		progress = (await applyNextUnifiedPermissionPage(env, progress))!
	const written = sqlite
		.prepare('SELECT * FROM grants WHERE backfill_source IS NOT NULL')
		.all()
	expect(written.length).toBeGreaterThan(25)
	expect(written).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				resource_id: 'file-from-do',
				subject_id: creator,
			}),
		]),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({
			resource_id: 'package-test',
			subject_id: creator,
		}),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({
			resource_id: 'job-from-jobs',
			subject_id: admin,
		}),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({ resource_type: 'credential' }),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({ resource_id: 'job-owned-elsewhere' }),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({ resource_id: 'operator-shell' }),
	)
	expect(progress.applied).toBe(written.length)
	while (progress.phase === 'verify')
		progress = (await verifyNextUnifiedPermissionPage(env, progress))!
	expect(progress.phase).toBe('complete')
	expect(await readUnifiedPermissionCoverage({ db, orgId })).toEqual({
		total: 1,
		verified: 1,
		activated: 0,
		legacy: 1,
		preflight: {
			observedGranted: 1,
			configuredUnobserved: 0,
			memberAffectedAutomations: 0,
			unverifiedAutomations: 0,
			unresolved: 0,
		},
	})
	expect(await start('again')).toBeNull()
	expect(
		sqlite
			.prepare('SELECT * FROM grants WHERE backfill_source IS NOT NULL')
			.all(),
	).toEqual([
		...written,
		expect.objectContaining({
			resource_id: 'credential-test',
			subject_id: admin,
			created_by_user_id: 'migration',
		}),
	])
	expect(sqlite.prepare('SELECT * FROM access_cache').all()).toEqual([])
	needs.mockRestore()
	stamp.mockRestore()
})
