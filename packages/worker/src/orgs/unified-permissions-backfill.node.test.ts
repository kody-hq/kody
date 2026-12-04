import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import * as needsClosure from '#worker/credentials/credential-needs-closure.ts'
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
	backfillUnifiedPermissions,
	verifyUnifiedPermissions,
} from './unified-permissions-backfill.ts'

const migrations = new URL('../../migrations/', import.meta.url)
const cutoverMigration = '0342-unified-permission-global-cutover.sql'
const replanMigration = '0343-replan-unified-permission-backfill.sql'

test('an org created after cutover is never planned, applied, or verified against the legacy floor', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrations)
	const cutoff = sqlite
		.prepare('SELECT captured_at FROM unified_permission_cutover')
		.get()!
	const after = new Date(
		Date.parse(String(cutoff.captured_at)) + 1,
	).toISOString()
	const orgId = 'new-org'
	sqlite
		.prepare(
			'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
		)
		.run(orgId, orgId, after, after)
	const env = { APP_DB: createD1FromSqlite(sqlite) } as Env
	for (const mode of ['dry_run', 'apply'] as const) {
		expect(
			await backfillUnifiedPermissions({ env, orgId, mode }),
		).toMatchObject({
			planned: 0,
			written: 0,
			applied: 0,
			grants: [],
		})
	}
	expect(await verifyUnifiedPermissions({ env, orgId })).toMatchObject({
		decisions: 0,
		failures: [],
		expectedDeltas: [],
	})
})

test('dry run and apply use authoritative inventories; reruns and cross-org grants are fenced', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrations, { before: cutoverMigration })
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
	) VALUES (?, ?, ?, 'daily', 'src-1', ?, '{}', 'UTC', ?, ?, ?, ?)`)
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
				async permissionBackfillInventory(id: string) {
					inventoryCalls.push(id)
					return id === orgId
						? [
								{ id: 'file-from-do', creator, createdAt: now },
								...Array.from({ length: 7 }, (_, index) => ({
									id: `file-${index}`,
									creator,
									createdAt: now,
								})),
							]
						: []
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
	sqlite
		.prepare(`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, person_user_id, enablement_id, credential_ids_json, created_at, updated_at)
		VALUES ('mapping', ?, 'package-test', 'chat', 'enablement', ?, ?, '["credential-test"]', ?, ?)`)
		.run(orgId, admin, enablement.id, now, now)
	sqlite.exec(readFileSync(new URL(cutoverMigration, migrations), 'utf8'))
	// This promotion is after the global cutover but before the first org apply.
	sqlite
		.prepare(
			"UPDATE org_memberships SET role = 'admin' WHERE org_id = ? AND user_id = ?",
		)
		.run(orgId, creator)
	expect(
		(await backfillUnifiedPermissions({ env, orgId: owner, mode: 'dry_run' }))
			.grants,
	).toEqual([
		expect.objectContaining({
			member: expect.objectContaining({ user_id: owner }),
			resource: expect.objectContaining({
				id: 'job-person-owned',
				type: 'job',
			}),
		}),
	])
	const verify = () => verifyUnifiedPermissions({ env, orgId })
	const grants = () => sqlite.prepare('SELECT * FROM grants ORDER BY id').all()
	const epoch = () =>
		sqlite.prepare('SELECT access_epoch FROM orgs WHERE id = ?').get(orgId)
	const run = (mode: 'apply' | 'dry_run') =>
		backfillUnifiedPermissions({ env, orgId, mode })
	const beforeEpoch = epoch()
	const dry = await run('dry_run')
	expect(dry).toMatchObject({
		planned: 47,
		written: 0,
		applied: 0,
		nextCursor: null,
	})
	expect(dry.grants).not.toContainEqual(
		expect.objectContaining({
			member: expect.objectContaining({ user_id: creator }),
			resource: expect.objectContaining({ id: 'oauth-org' }),
		}),
	)
	expect(grants()).toEqual([])
	expect(
		sqlite.prepare('SELECT * FROM unified_permission_backfill_snapshots').all(),
	).toEqual([])
	expect(epoch()).toEqual(beforeEpoch)
	expect((await verify()).enablements).toMatchObject([
		{
			eligible: false,
			legacyEligible: true,
			change: 'lost',
			credentialIds: ['credential-test'],
			packageId: 'package-test',
			instanceId: 'job-from-jobs',
		},
	])
	expect((await verify()).failures).not.toEqual([])
	for (const userId of [owner, admin]) {
		expect((await verify()).failures).toContainEqual({
			userId,
			resource: 'credential:oauth-org',
			permission: 'integration:view',
			before: true,
			after: false,
		})
		expect(dry.grants).toContainEqual(
			expect.objectContaining({
				member: expect.objectContaining({ user_id: userId }),
				resource: expect.objectContaining({ id: 'oauth-org' }),
				permissions: [
					'integration:use',
					'integration:view',
					'integration:write',
					'integration:delete',
					'integration:manage_access',
				],
			}),
		)
	}
	expect(sqlite.prepare('SELECT * FROM access_cache').all()).toEqual([])
	inventoryCalls.length = 0
	const first = await run('apply')
	expect(first.applied).toBe(25)
	expect(first.grants).toEqual(dry.grants.slice(0, 25))
	const { capturedAt } = JSON.parse(
		(
			sqlite
				.prepare(`SELECT plan_json FROM unified_permission_backfill_snapshots
			WHERE org_id = ? AND after_grant = ''`)
				.get(orgId) as { plan_json: string }
		).plan_json,
	) as { capturedAt: string }
	const afterCapture = new Date(Date.parse(capturedAt) + 1).toISOString()
	sqlite
		.prepare(`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, created_at)
			VALUES ('new-package', ?, 'new-package', 'new-package', '', 'new-source', ?)`)
		.run(orgId, afterCapture)
	sqlite
		.prepare(`INSERT INTO secret_entries (id, bucket_id, name, encrypted_value, provider, created_at)
			VALUES ('new-secret', 'bucket', 'new-secret', 'non-empty-fixture', 'slack', ?)`)
		.run(afterCapture)
	const last = await backfillUnifiedPermissions({
		env,
		orgId,
		mode: 'apply',
		cursor: first.nextCursor!,
	})
	expect(last).toMatchObject({ applied: 22, nextCursor: null })
	expect(last.grants).toEqual(dry.grants.slice(25))
	expect(inventoryCalls).toEqual([orgId])
	const written = grants()
	expect(written).toHaveLength(47)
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
			...[packageJob, profileJob].map((id) =>
				expect.objectContaining({ resource_id: id, subject_id: creator }),
			),
			expect.objectContaining({
				resource_id: 'job-legacy-owner',
				subject_id: owner,
			}),
			expect.objectContaining({ resource_id: 'inbox', subject_id: admin }),
			expect.objectContaining({ resource_id: 'context', subject_id: admin }),
			expect.objectContaining({
				resource_id: 'package-test',
				subject_id: creator,
			}),
		]),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({ resource_id: 'job-owned-elsewhere' }),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({
			resource_id: 'context',
			subject_id: owner,
		}),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({ resource_id: 'operator-shell' }),
	)
	expect(written).not.toContainEqual(
		expect.objectContaining({
			resource_id: 'member-context',
			subject_id: creator,
		}),
	)
	const nextEpoch = epoch()
	expect(nextEpoch).not.toEqual(beforeEpoch)
	expect(await run('apply')).toMatchObject({ applied: 0, written: 47 })
	expect(grants()).toEqual(written)
	expect(epoch()).toEqual(nextEpoch)
	expect(
		await auditDb
			.prepare(
				`SELECT count(*) AS count FROM org_audit_events WHERE org_id = ? AND action = 'grant.created'`,
			)
			.bind(orgId)
			.first(),
	).toEqual({ count: 47 })
	expect(await verify()).toMatchObject({
		failures: [],
		enablements: [
			{
				eligible: true,
				legacyEligible: true,
				change: 'unchanged',
				enablerUserId: admin,
				credentialIds: ['credential-test'],
			},
		],
	})
	expect((await verify()).expectedDeltas).not.toContainEqual(
		expect.objectContaining({ userId: creator }),
	)
	sqlite
		.prepare(
			'UPDATE unified_permission_backfill_progress SET captured_at = NULL, completed_at = ? WHERE org_id = ?',
		)
		.run(capturedAt, orgId)
	expect((await verify()).failures).toEqual([])
	const oauthGrant = written.find(
		(grant) => grant.resource_id === 'oauth-org' && grant.subject_id === owner,
	)!
	const oauthGrantId = oauthGrant.id
	if (typeof oauthGrantId !== 'string')
		throw new Error('Missing OAuth grant ID')
	sqlite
		.prepare('DELETE FROM grant_permissions WHERE grant_id = ?')
		.run(oauthGrantId)
	sqlite.prepare('DELETE FROM grants WHERE id = ?').run(oauthGrantId)
	expect(await run('apply')).toMatchObject({ applied: 0, written: 46 })
	expect((await verify()).failures).toContainEqual(
		expect.objectContaining({
			resource: 'credential:oauth-org',
			userId: owner,
		}),
	)
	sqlite.exec(readFileSync(new URL(replanMigration, migrations), 'utf8'))
	expect(await run('apply')).toMatchObject({ applied: 1, written: 46 })
	expect((await verify()).failures).toEqual([])
	sqlite
		.prepare(`DELETE FROM grant_permissions WHERE permission = 'secret:use' AND grant_id IN (
		SELECT id FROM grants WHERE resource_id = 'credential-test' AND subject_id = ?
	)`)
		.run(admin)
	expect((await verify()).enablements).toMatchObject([
		{
			eligible: false,
			legacyEligible: true,
			change: 'lost',
		},
	])
	sqlite
		.prepare(
			`UPDATE secret_entries SET deleted_at = ? WHERE id = 'credential-test'`,
		)
		.run(now)
	expect((await verify()).enablements).toMatchObject([
		{
			eligible: false,
			legacyEligible: false,
			change: 'unchanged',
		},
	])
	sqlite
		.prepare(`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at, backfill_source)
		VALUES ('extra', ?, 'machine_capability', 'unknown', 'user', ?, ?, ?, ?, 'unified-resource-permissions')`)
		.run(orgId, admin, owner, now, now)
	sqlite.exec(
		`INSERT INTO grant_permissions (grant_id, permission) VALUES ('extra', 'machine_capability:use')`,
	)
	expect((await verify()).failures).toContainEqual({
		userId: admin,
		resource: 'machine_capability:unknown',
		permission: 'machine_capability:use',
		before: false,
		after: true,
	})
	needs.mockRestore()
	expect(sqlite.prepare('SELECT * FROM access_cache').all()).toEqual([])
})
