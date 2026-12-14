import { DatabaseSync } from 'node:sqlite'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { upsertSecretProviderBinding } from '#worker/secrets/secret-providers/repo.ts'
import { AccountDeletionWritersActiveError } from '#worker/account/deletion-state.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { softDeleteOrg } from '#worker/orgs/soft-delete.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import {
	getEntitySourceByIdForUser,
	insertEntitySource,
	listEntitySourcesForExternalReconcile,
} from '#worker/repo/entity-sources.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { runPackageCopy } from './package-copy.ts'

const { writeDraft, loadPublished } = vi.hoisted(() => ({
	writeDraft: vi.fn(),
	loadPublished: vi.fn(),
}))

vi.mock('#worker/repo/published-source-sync.ts', () => ({
	writeIndependentPackageDraft: writeDraft,
}))
vi.mock('#worker/repo/published-source.ts', () => ({
	loadPublishedEntitySource: loadPublished,
}))
vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('../credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)
vi.mock('#worker/repo/source-service.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	async ensureEntitySource(input: Parameters<typeof createSource>[0]) {
		return createSource(input)
	},
}))

const revision = 'a'.repeat(40)
const editedRevision = 'b'.repeat(40)

async function createSource(input: {
	db: D1Database
	userId: OwnerId
	entityId: string
	publishedCommit?: string
	manifestPath: string
	sourceRoot: string
	requiresExplicitFirstPublish?: boolean
}) {
	const now = new Date().toISOString()
	const source = {
		id: crypto.randomUUID(),
		user_id: input.userId,
		entity_kind: 'package' as const,
		entity_id: input.entityId,
		repo_id: `package-${input.entityId}`,
		manifest_path: input.manifestPath,
		source_root: input.sourceRoot,
		published_commit: input.publishedCommit ?? null,
		indexed_commit: null,
		last_external_check_at: null,
		external_check_until: null,
		created_at: now,
		updated_at: now,
	}
	await insertEntitySource(input.db, source, {
		requiresExplicitFirstPublish: input.requiresExplicitFirstPublish,
	})
	return source
}

async function fixture() {
	writeDraft.mockReset()
	loadPublished.mockReset()
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const auditDb = createAuditTestDb()
	const jobsDb = new DatabaseSync(':memory:')
	applyAllMigrations(
		jobsDb,
		new URL('../../../jobs-worker/migrations/', import.meta.url),
	)
	const env = {
		...createInMemoryUserMeterEnv().env,
		APP_DB: db,
		AUDIT_DB: auditDb,
		JOBS: createD1JobsStore(createD1FromSqlite(jobsDb)),
	} as unknown as Env
	const actor = testStableUserIdFromEmail('copy-test@example.com')
	const owner = testStableUserIdFromEmail('owner-test@example.com')
	for (const [userId, username] of [
		[actor, 'copier'],
		[owner, 'owner'],
	] as const) {
		await provisionPersonalOrg(db, { stableUserId: userId, username })
		sqlite
			.prepare(
				"INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id) VALUES (?, ?, 'unused', ?, ?)",
			)
			.run(username, `${username}@example.com`, userId, userId)
	}
	const sourceOrg = ownerIdFromStored(crypto.randomUUID())
	const targetOrg = ownerIdFromStored(crypto.randomUUID())
	for (const [orgId, username] of [
		[sourceOrg, 'source-team'],
		[targetOrg, 'target-team'],
	] as const) {
		await provisionPersonalOrg(db, { stableUserId: owner, orgId, username })
		sqlite
			.prepare(
				"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)",
			)
			.run(orgId, actor, new Date().toISOString())
	}
	const request = deriveRequestContext({
		source: { kind: 'session' },
		user: { userId: personIdFromStored(actor), username: 'copier' },
	})
	const packageId = crypto.randomUUID()
	const source = await createSource({
		db,
		userId: sourceOrg,
		entityId: packageId,
		publishedCommit: revision,
		manifestPath: 'package.json',
		sourceRoot: '/',
	})
	const insertPackage = (
		id: string,
		userId: OwnerId,
		sourceId: string,
		name: string,
	) =>
		insertSavedPackage(
			db,
			{
				id,
				user_id: userId,
				name,
				source_id: sourceId,
				description: 'Example package',
				tags_json: '[]',
				search_text: null,
				has_app: 0,
				has_skills: 0,
				hidden: 0,
				is_private: 1,
			},
			null,
			{ stamp: false },
		)
	await insertPackage(packageId, sourceOrg, source.id, '@source-team/example')
	const manifest = JSON.stringify({
		name: '@source-team/example',
		exports: { '.': './index.ts' },
		kody: {
			description: 'Example package',
			jobs: {
				scheduled: {
					entry: './index.ts',
					schedule: { type: 'cron', expression: '0 * * * *' },
				},
			},
		},
	})
	const files = {
		'package.json': manifest,
		'index.ts': 'export default () => "original"',
	}
	loadPublished.mockImplementation(
		async (input: { source: { published_commit: string } }) => ({
			files:
				input.source.published_commit === revision
					? files
					: { ...files, 'index.ts': 'export default () => "later"' },
		}),
	)
	const grantRead = () =>
		upsertGrant({
			db,
			orgId: sourceOrg,
			resourceType: 'package',
			resourceId: packageId,
			family: 'package',
			subject: { type: 'user', id: actor },
			permissions: ['package:read'],
			preset: null,
			createdByUserId: owner,
			audit: createTestOrgAuditWriter({
				appDb: db,
				db: auditDb,
				actorUserId: owner,
			}),
		})
	const allowTargetCreate = () =>
		sqlite
			.prepare('UPDATE orgs SET members_can_create_packages = 1 WHERE id = ?')
			.run(targetOrg)
	const setRevision = (commit: string | null) =>
		sqlite
			.prepare('UPDATE entity_sources SET published_commit = ? WHERE id = ?')
			.run(commit, source.id)
	const args = {
		env,
		request,
		fromOrgId: sourceOrg,
		toOrgId: targetOrg,
		packageId,
	}
	const plan = (targetName?: string) =>
		runPackageCopy({
			...args,
			mode: 'dry-run',
			...(targetName && { targetName }),
		})
	const apply = (expectedFingerprint: string, targetName?: string) =>
		runPackageCopy({
			...args,
			mode: 'apply',
			expectedFingerprint,
			...(targetName && { targetName }),
		})
	return {
		env,
		db,
		sqlite,
		auditDb,
		jobsDb,
		sourceOrg,
		targetOrg,
		source,
		files,
		grantRead,
		allowTargetCreate,
		setRevision,
		plan,
		apply,
		insertPackage,
	}
}

test('holds the target org write lease while writing the copied Git draft', async () => {
	const t = await fixture()
	await t.grantRead()
	t.allowTargetCreate()
	const plan = await t.plan()
	writeDraft.mockImplementationOnce(async () => {
		await expect(
			softDeleteOrg({
				env: t.env,
				orgId: t.targetOrg,
				actorUserId: 'owner',
			}),
		).rejects.toBeInstanceOf(AccountDeletionWritersActiveError)
	})
	await expect(t.apply(plan.fingerprint)).resolves.toMatchObject({
		outcome: 'applied',
	})
	expect(writeDraft).toHaveBeenCalledTimes(1)
})

test('separately requires source Read and target Create', async () => {
	const t = await fixture()
	expect((await t.plan()).findings.map(({ code }) => code)).toEqual([
		'source_read_denied',
		'target_create_denied',
	])
	expect(loadPublished).not.toHaveBeenCalled()
	await t.grantRead()
	const plan = await t.plan()
	expect(plan.findings.map(({ code }) => code)).toEqual([
		'target_create_denied',
	])
	expect((await t.apply(plan.fingerprint)).outcome).toBe('refused')
	expect(writeDraft).not.toHaveBeenCalled()
})

test('requires the published revision and refuses a held revision without falling back', async () => {
	const t = await fixture()
	await t.grantRead()
	t.allowTargetCreate()
	t.setRevision(null)
	expect((await t.plan()).findings).toEqual([
		expect.objectContaining({
			code: 'no_published_revision',
			message: expect.stringContaining('Publish the source'),
		}),
	])
	t.setRevision(revision)
	t.sqlite
		.prepare(
			'UPDATE entity_sources SET held_commit = ?, serving_commit = ? WHERE id = ?',
		)
		.run(revision, editedRevision, t.source.id)
	expect((await t.plan()).findings).toEqual([
		expect.objectContaining({
			code: 'published_revision_held_for_approval',
			message: expect.stringContaining('Approve the published revision'),
		}),
	])
	expect(loadPublished).not.toHaveBeenCalled()
})

test('reports target collisions and rejects a stale fingerprint after a new source publish', async () => {
	const t = await fixture()
	await t.grantRead()
	t.allowTargetCreate()
	const id = crypto.randomUUID()
	const target = await createSource({
		db: t.db,
		userId: t.targetOrg,
		entityId: id,
		manifestPath: 'package.json',
		sourceRoot: '/',
	})
	await t.insertPackage(id, t.targetOrg, target.id, '@target-team/example')
	expect((await t.plan()).findings.map(({ code }) => code)).toEqual([
		'name_collision',
	])
	expect(
		(await t.plan('@wrong-team/example')).findings.map(({ code }) => code),
	).toEqual(['target_scope_or_name_invalid'])
	const plan = await t.plan('other-name')
	expect(plan.target_name).toBe('@target-team/other-name')
	t.setRevision(editedRevision)
	const stale = await t.apply(plan.fingerprint, 'other-name')
	expect(stale.outcome).toBe('refused')
	expect(stale.findings.map(({ code }) => code)).toEqual(['plan_drifted'])
	expect(writeDraft).not.toHaveBeenCalled()
})

test('reports live secret provider bindings even without credential mappings', async () => {
	const t = await fixture()
	await t.grantRead()
	t.allowTargetCreate()
	const prior = await t.plan()
	expect(prior.skipped?.credential_secret_bindings).toBe(0)
	const binding = {
		userId: t.sourceOrg,
		providerId: 'fixture-vault',
		packageId: t.source.entity_id,
		doorSecretName: 'FIXTURE_DOOR',
		doorCredentialId: 'fixture-door',
		configJson: '{}',
	}
	await upsertSecretProviderBinding(t.db, binding)
	await upsertSecretProviderBinding(t.db, {
		...binding,
		providerId: 'deleted-vault',
	})
	t.sqlite
		.prepare(
			'UPDATE secret_provider_bindings SET deleted_at = ? WHERE user_id = ? AND provider_id = ?',
		)
		.run(new Date().toISOString(), t.sourceOrg, 'deleted-vault')
	const plan = await t.plan()
	expect(plan.skipped?.credential_secret_bindings).toBe(1)
	expect(plan.fingerprint).not.toBe(prior.fingerprint)
	expect((await t.apply(plan.fingerprint)).outcome).toBe('applied')
	expect(
		t.sqlite
			.prepare('SELECT id FROM secret_provider_bindings WHERE user_id = ?')
			.all(t.targetOrg),
	).toHaveLength(0)
})

test('creates a private non-serving draft from the reviewed revision without jobs, grants or lineage, and audits both orgs', async () => {
	const t = await fixture()
	await t.grantRead()
	t.allowTargetCreate()
	const now = new Date().toISOString()
	const packageId = t.source.entity_id
	t.sqlite
		.prepare(
			"INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, created_at, updated_at) VALUES ('binding', ?, ?, 'fixture', 'org', ?, ?)",
		)
		.run(t.sourceOrg, packageId, now, now)
	t.sqlite
		.prepare(
			"INSERT INTO package_app_oauth_grants (id, person_id, org_username, kody_id, scopes, created_at) VALUES ('oauth', 'user', 'source-team', 'example', '[]', ?)",
		)
		.run(now)
	t.sqlite
		.prepare(
			"INSERT INTO enablements (id, org_id, package_id, trigger_kind, trigger_name, instance_id, enabler_user_id, origin, enabled_at, updated_at) VALUES ('trigger', ?, ?, 'cron', 'scheduled', 'instance', 'user', 'enabled', ?, ?)",
		)
		.run(t.sourceOrg, packageId, now, now)
	t.sqlite
		.prepare(
			"INSERT INTO webhook_endpoints (id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at) VALUES ('webhook', ?, ?, 'fixture', 'unused', ?, ?)",
		)
		.run(t.sourceOrg, packageId, now, now)
	t.sqlite
		.prepare(
			"INSERT INTO user_storage_buckets (user_id, storage_id, kind, created_at, last_seen_at) VALUES (?, ?, 'package', ?, ?)",
		)
		.run(t.sourceOrg, buildPackageStorageId(packageId), now, now)
	t.jobsDb
		.prepare(
			"INSERT INTO jobs (id, user_id, name, source_id, storage_id, schedule_json, timezone, caller_context_json, created_at, updated_at, next_run_at) VALUES (?, ?, 'scheduled', ?, 'job:fixture', ?, 'UTC', '{}', ?, ?, ?)",
		)
		.run(
			`package-job:${packageId}:scheduled`,
			t.sourceOrg,
			t.source.id,
			JSON.stringify({ type: 'cron', expression: '0 * * * *' }),
			now,
			now,
			now,
		)
	const plan = await t.plan('other-name')
	expect(plan.findings).toEqual([])
	expect(plan.skipped).toEqual({
		grants: 1,
		credential_secret_bindings: 1,
		oauth_connections: 1,
		package_storage_kv: {
			registered_buckets: 1,
			notice: expect.stringContaining('No package storage'),
		},
		jobs: { records: 1, declared: ['scheduled'] },
		triggers: { enablements: 1, declared_subscriptions: [] },
		webhooks: { endpoints: 1, declared: [] },
	})
	expect(plan.notice).toContain('Nothing is activated')
	expect(plan.notice).toContain(
		'A later publish can create the jobs and triggers',
	)
	const applied = await t.apply(plan.fingerprint, 'other-name')
	expect(applied.outcome).toBe('applied')
	expect(applied.next_action).toContain('packagePublishExternalPush')
	expect(applied.notice).toBe(plan.notice)
	const target = t.sqlite
		.prepare('SELECT * FROM saved_packages WHERE id = ?')
		.get(applied.created_package_id!)!
	expect(target).toMatchObject({
		is_private: 1,
		is_internet_visible: 0,
		has_app: 0,
	})
	const targetSource = await getEntitySourceByIdForUser(t.db, {
		id: String(target['source_id']),
		userId: t.targetOrg,
	})
	expect(targetSource).toMatchObject({
		published_commit: null,
		serving_commit: null,
	})
	expect(targetSource?.repo_id).not.toBe(t.source.repo_id)
	const reconcileCandidates = await listEntitySourcesForExternalReconcile(
		t.db,
		{
			before: new Date().toISOString(),
			limit: 100,
			includeAll: true,
		},
	)
	expect(reconcileCandidates.map((source) => source.id)).toContain(t.source.id)
	expect(reconcileCandidates.map((source) => source.id)).not.toContain(
		targetSource?.id,
	)
	const call = writeDraft.mock.calls[0]?.[0]
	expect(call).toMatchObject({
		publishedCommit: revision,
		targetRepoId: targetSource?.repo_id,
		files: t.files,
	})
	expect(JSON.parse(call.manifest)).toMatchObject({
		name: '@target-team/other-name',
		kody: { jobs: { scheduled: expect.any(Object) } },
	})
	t.setRevision(editedRevision)
	expect(writeDraft).toHaveBeenCalledTimes(1)
	expect(call.files['index.ts']).toBe(t.files['index.ts'])
	expect(
		t.jobsDb.prepare('SELECT id FROM jobs WHERE user_id = ?').all(t.targetOrg),
	).toHaveLength(0)
	expect(
		t.sqlite
			.prepare('SELECT id FROM credential_mappings WHERE org_id = ?')
			.all(t.targetOrg),
	).toHaveLength(0)
	expect(
		t.sqlite
			.prepare(
				"SELECT id FROM package_app_oauth_grants WHERE org_username = 'target-team'",
			)
			.all(),
	).toHaveLength(0)
	expect(
		t.sqlite
			.prepare('SELECT id FROM webhook_endpoints WHERE user_id = ?')
			.all(t.targetOrg),
	).toHaveLength(0)
	expect(
		t.sqlite
			.prepare('SELECT storage_id FROM user_storage_buckets WHERE user_id = ?')
			.all(t.targetOrg),
	).toHaveLength(0)
	expect(
		t.sqlite
			.prepare('SELECT * FROM enablements WHERE org_id = ?')
			.all(t.targetOrg),
	).toHaveLength(0)
	expect(
		t.sqlite.prepare('SELECT * FROM grants WHERE org_id = ?').all(t.targetOrg),
	).toHaveLength(0)
	expect(
		t.sqlite
			.prepare('SELECT * FROM community_forks WHERE forker_user_id = ?')
			.all(t.targetOrg),
	).toHaveLength(0)
	const events = await t.auditDb
		.prepare(
			"SELECT org_id, action FROM org_audit_events WHERE action IN ('package.copied_out', 'package.copied_in')",
		)
		.all()
	expect(events.results).toEqual(
		expect.arrayContaining([
			{ org_id: t.sourceOrg, action: 'package.copied_out' },
			{ org_id: t.targetOrg, action: 'package.copied_in' },
		]),
	)
	expect(events.results).toHaveLength(2)
})
