import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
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
	await publish('commit-b')
	await write('commit-b', {
		...original,
		'index.ts':
			'import { credential } from "kody:runtime"; export const run = async () => (await credential("mail")).fetch("https://mail.example")',
	})
	expect(previousServingCommit()).toBeNull()
	await expect(advance('commit-b', unreadableHistory)).resolves.toBe(true)
	await expect(pending()).resolves.toEqual(new Set(['mail', 'other']))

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
})
