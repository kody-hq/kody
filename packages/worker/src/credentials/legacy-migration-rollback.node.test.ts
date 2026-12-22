import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { adminNotionCredentialRollbackCleanupCapability } from '#mcp/capabilities/admin/admin-notion-credential-rollback-cleanup.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	advanceEntitySourceServingCommit,
	readEntitySourceById,
} from '#worker/repo/entity-sources.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	loadLegacyMigrationApprovalKeys,
	planServingLegacyMigrationApprovals,
	servingLegacyMigrationPublishFields,
} from './legacy-migration-approvals.ts'
import { checkLegacyPlaceholderPublish } from './legacy-placeholder-publish-gate.ts'

const sourceId = 'source-site'
const packageId = 'package-site'
const ownerId = ownerIdFromStored('owner')
const now = '2026-04-12T00:00:00.000Z'

test('a non-app package can restore its previous serving snapshot without inheriting the abandoned revision approval', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
	} as Env
	const unreadableHistory = {
		...env,
		APP_DB: new Proxy(db, {
			get(target, key, receiver) {
				if (key === 'prepare') {
					return (sql: string) => {
						if (sql.includes('SELECT previous_serving_commit'))
							throw new Error('Serving history unavailable')
						return target.prepare(sql)
					}
				}
				return Reflect.get(target, key, receiver)
			},
		}),
	}
	await db
		.prepare(`INSERT INTO entity_sources (id,user_id,entity_kind,entity_id,repo_id,published_commit,serving_commit,manifest_path,source_root,created_at,updated_at)
		VALUES (?,?,'package',?,'repo-site','commit-a','commit-a','package.json','/',?,?)`)
		.bind(sourceId, ownerId, packageId, now, now)
		.run()
	await db
		.prepare(`INSERT INTO saved_packages (id,user_id,name,kody_id,description,source_id,created_at,updated_at)
		VALUES (?,?,'@owner/site','site','Site',?,?,?)`)
		.bind(packageId, ownerId, sourceId, now, now)
		.run()
	const publish = (commit: string) =>
		db
			.prepare('UPDATE entity_sources SET published_commit = ? WHERE id = ?')
			.bind(commit, sourceId)
			.run()
	const readSource = async () => (await readEntitySourceById(db, sourceId))!
	const original = {
		'package.json': JSON.stringify({
			name: '@owner/site',
			kody: {
				description: 'Site',
				credentials: {
					mail: { kind: 'secret', description: 'Mail' },
					other: { kind: 'secret', description: 'Other' },
				},
			},
		}),
		'index.ts':
			'export const run = () => fetch("https://mail.example", { headers: { Authorization: "Bearer {{secret:mail}}" } })',
	}
	const write = async (
		published_commit: string,
		files: Record<string, string>,
	) =>
		writePublishedSourceSnapshot({
			env,
			source: { ...(await readSource()), published_commit },
			files,
		})
	const advance = async (commit: string, advanceEnv = env) => {
		const source = await readSource()
		const statements = await planServingLegacyMigrationApprovals({
			env: advanceEnv,
			source,
			commit,
		})
		return advanceEntitySourceServingCommit(
			db,
			{
				id: sourceId,
				userId: ownerId,
				commit,
				expectedServingCommit: source.serving_commit,
			},
			[],
			statements,
		)
	}
	const previousServingCommit = () =>
		sqlite
			.prepare(
				'SELECT previous_serving_commit FROM entity_sources WHERE id = ?',
			)
			.get(sourceId)?.['previous_serving_commit']
	const pending = () =>
		loadLegacyMigrationApprovalKeys({ db, orgId: ownerId, packageId })

	await write('commit-a', original)
	await db
		.prepare(`INSERT INTO legacy_credential_migration_approvals
			(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			VALUES (?, ?, ?, 'commit-a', 'other', 'earlier')`)
		.bind(ownerId, packageId, sourceId)
		.run()
	const migrated = {
		...original,
		'index.ts':
			'import { credential } from "kody:runtime"; export const run = async () => (await credential("mail")).fetch("https://mail.example")',
	}
	await publish('commit-b')
	await write('commit-b', migrated)
	expect(previousServingCommit()).toBeNull()
	await expect(advance('commit-b', unreadableHistory)).resolves.toBe(true)
	await expect(pending()).resolves.toEqual(new Set(['mail', 'other']))
	await db
		.prepare(`INSERT INTO credential_mappings
			(id, org_id, package_id, target, need_key, credential_ids_json, grandfathered_json, created_at, updated_at)
			VALUES ('abandoned', ?, ?, 'org', 'mail', '["key"]', '{"revision":"commit-b"}', ?, ?),
				('other-revision', ?, ?, 'org', 'other', '["key"]', '{"revision":"commit-a"}', ?, ?),
				('owner-mapping', ?, ?, 'org', 'owner-choice', '["key"]', NULL, ?, ?)`)
		.bind(
			ownerId,
			packageId,
			now,
			now,
			ownerId,
			packageId,
			now,
			now,
			ownerId,
			packageId,
			now,
			now,
		)
		.run()

	const source = await readSource()
	expect(previousServingCommit()).toBe('commit-a')
	await expect(
		checkLegacyPlaceholderPublish({
			env: unreadableHistory,
			source,
			files: original,
			nextCommit: 'commit-c',
		}),
	).resolves.toMatchObject({ block: true })
	await expect(
		checkLegacyPlaceholderPublish({
			env,
			source,
			files: original,
			nextCommit: 'commit-c',
		}),
	).resolves.toMatchObject({ block: false })
	await expect(
		checkLegacyPlaceholderPublish({
			env,
			source,
			files: {
				...original,
				'index.ts': original['index.ts'] + '\nexport const extra = 1',
			},
			nextCommit: 'commit-c',
		}),
	).resolves.toMatchObject({ block: true })
	await publish('commit-c')
	await write('commit-c', original)
	await expect(advance('commit-c', unreadableHistory)).rejects.toThrow(
		'Could not verify legacy credential rollback history.',
	)
	expect((await readSource()).serving_commit).toBe('commit-b')
	await expect(pending()).resolves.toEqual(new Set(['mail', 'other']))
	await expect(advance('commit-c')).resolves.toBe(true)
	await expect(pending()).resolves.toEqual(new Set(['other']))
	expect(
		sqlite.prepare('SELECT id FROM credential_mappings ORDER BY id').all(),
	).toEqual([{ id: 'other-revision' }, { id: 'owner-mapping' }])
	expect(
		sqlite.prepare('SELECT * FROM credential_mapping_removals').all(),
	).toEqual([])
	expect(
		sqlite.prepare('SELECT * FROM credential_mapping_decisions').all(),
	).toEqual([])

	await publish('commit-d')
	await write('commit-d', migrated)
	expect(previousServingCommit()).toBe('commit-b')
	await expect(advance('commit-d')).resolves.toBe(true)
	await expect(
		servingLegacyMigrationPublishFields({
			env,
			orgId: ownerId,
			packageId,
			commit: 'commit-d',
		}),
	).resolves.toMatchObject({
		legacy_credential_migration: [
			{ needKey: 'mail', outcome: 'approval_required' },
		],
	})
})

test('the one-time Notion cleanup previews and audits only the abandoned auto-bind, without an owner decision', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const notion = '90e01fe2-016a-4963-b91c-d733fd30ef03'
	const abandoned = '6519f800491f5cda79ab88da30ed934989690e9a'
	const restored = '334f493a2f5e95420d6a4cb7e8af431932c4432f'
	const need = 'NOTION_AD_TRACKER_API_KEY'
	const binding =
		'{"hosts":["api.notion.com"],"inject":{"kind":"query","param":"key"}}'
	sqlite
		.prepare(`INSERT INTO entity_sources
		(id,user_id,entity_kind,entity_id,repo_id,published_commit,serving_commit,previous_serving_commit,manifest_path,source_root,created_at,updated_at)
		VALUES (?,?,'package',?,'repo',?,?,?,'package.json','/',?,?)`)
		.run(sourceId, ownerId, notion, restored, restored, abandoned, now, now)
	sqlite
		.prepare(`INSERT INTO saved_packages (id,user_id,name,kody_id,description,source_id,created_at,updated_at)
		VALUES (?,?,'@owner/notion','notion','Notion',?,?,?)`)
		.run(notion, ownerId, sourceId, now, now)
	sqlite
		.prepare(`INSERT INTO credential_mappings
		(id,org_id,package_id,target,need_key,credential_ids_json,grandfathered_json,created_at,updated_at)
		VALUES ('leftover',?,?,'org',?,'["key"]',?,?,?),
			('owner-choice',?,?,'org','different-need','["key"]',NULL,?,?)`)
		.run(ownerId, notion, need, binding, now, now, ownerId, notion, now, now)
	const cleanup = (input: { dryRun?: boolean }, roles = ['admin']) =>
		adminNotionCredentialRollbackCleanupCapability.handler(input, {
			env: { APP_DB: createD1FromSqlite(sqlite) } as Env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://heykody.dev',
				user: {
					userId: personIdFromStored('operator'),
					username: 'operator',
					email: 'operator@example.com',
					displayName: 'Operator',
					roles,
				},
			}),
		})
	const mappings = () =>
		sqlite.prepare('SELECT id FROM credential_mappings ORDER BY id').all()
	await expect(cleanup({ dryRun: false }, ['user'])).rejects.toThrow(
		'lacks required role "admin"',
	)
	await expect(cleanup({ dryRun: false })).resolves.toEqual({
		dryRun: false,
		mappingId: null,
		removed: false,
	})
	expect(mappings()).toEqual([{ id: 'leftover' }, { id: 'owner-choice' }])
	sqlite
		.prepare(`INSERT INTO legacy_credential_migration_outcomes
		(org_id,package_id,commit_sha,need_key,details_json,recorded_at)
		VALUES (?,?,?,?,'{"outcome":"bound"}',?)`)
		.run(ownerId, notion, abandoned, need, now)
	const setBinding = sqlite.prepare(
		"UPDATE credential_mappings SET grandfathered_json = ? WHERE id = 'leftover'",
	)
	setBinding.run('[]')
	await expect(cleanup({ dryRun: false })).resolves.toEqual({
		dryRun: false,
		mappingId: null,
		removed: false,
	})
	setBinding.run(binding)
	await expect(cleanup({})).resolves.toEqual({
		dryRun: true,
		mappingId: 'leftover',
		removed: false,
	})
	expect(sqlite.prepare('SELECT * FROM org_audit_outbox').all()).toEqual([])
	expect(mappings()).toEqual([{ id: 'leftover' }, { id: 'owner-choice' }])
	await expect(cleanup({ dryRun: false })).resolves.toEqual({
		dryRun: false,
		mappingId: 'leftover',
		removed: true,
	})
	await expect(cleanup({ dryRun: false })).resolves.toEqual({
		dryRun: false,
		mappingId: null,
		removed: false,
	})
	expect(mappings()).toEqual([{ id: 'owner-choice' }])
	expect(
		sqlite
			.prepare(`SELECT
		json_extract(payload_json, '$.actorUserId') AS actor,
		json_extract(payload_json, '$.action') AS action,
		json_extract(payload_json, '$.resourceId') AS package_id
		FROM org_audit_outbox`)
			.all(),
	).toEqual([
		{
			actor: 'operator',
			action: 'admin.credential_mapping.rollback_cleanup',
			package_id: notion,
		},
	])
	expect(
		sqlite.prepare('SELECT * FROM credential_mapping_removals').all(),
	).toEqual([])
	expect(
		sqlite.prepare('SELECT * FROM credential_mapping_decisions').all(),
	).toEqual([])
})
