import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { createInMemoryRepoSessionIndexEnv } from '#worker/test-support/repo-session-index.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { publishedPayloadChunkPrefix } from '#worker/package-runtime/published-payload-kv.ts'
import { emptyArtifactPublicationsViewSql } from './entity-sources-test-schema.ts'
import type { RepoSessionIndexRpc } from './repo-session-index-do.ts'
import type { RepoSessionRow } from './types.ts'
import {
	advanceEntitySourceServingCommit,
	deleteEntitySource,
	claimEntitySourcePublishAttempt,
	externalReconcileGraceMs,
	getEntitySourceById,
	listEntitySourcesByIds,
	listEntitySourcesByIdsForUser,
	listEntitySourcesForExternalReconcile,
	markEntitySourcePendingExternalReconcile,
	moveEntitySourcePublishedCommit,
	readEntitySourceById,
	revertEntitySourcePublishedCommit,
	revertEntitySourcePublishedCommitTo,
	updateEntitySource,
} from './entity-sources.ts'

function catalogSessionRow(
	overrides: Partial<RepoSessionRow> & Pick<RepoSessionRow, 'id' | 'user_id'>,
): RepoSessionRow {
	return {
		source_id: 'source-1',
		source_repo_id: 'repo-1',
		session_branch: `sessions/${overrides.id}`,
		source_branch: 'main',
		base_commit: 'commit',
		source_root: '/',
		conversation_id: null,
		status: 'active',
		expires_at: null,
		last_checkpoint_at: null,
		last_checkpoint_commit: null,
		last_check_run_id: null,
		last_check_tree_hash: null,
		created_at: '2026-06-24T19:00:00.000Z',
		updated_at: '2026-06-24T19:00:00.000Z',
		...overrides,
	}
}

function entitySourcesSqlite() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE entity_sources (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			entity_kind TEXT NOT NULL,
			entity_id TEXT NOT NULL,
			repo_id TEXT NOT NULL,
			published_commit TEXT,
			serving_commit TEXT,
			held_commit TEXT,
 assets_manifest_digest TEXT, pending_assets_digest TEXT,
			indexed_commit TEXT,
			manifest_path TEXT NOT NULL,
			source_root TEXT NOT NULL,
			last_external_check_at TEXT,
			external_check_until TEXT,
			deleted_at TEXT,

			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			publish_attempt_seq INTEGER NOT NULL DEFAULT 0,
			published_attempt INTEGER NOT NULL DEFAULT 0
		);
	`)
	return sqlite
}

test('source deletion removes only its repo-session storage inventory', async () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE entity_sources (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			deleted_at TEXT
		);
		CREATE TABLE user_storage_buckets (
			user_id TEXT NOT NULL,
			storage_id TEXT NOT NULL,
			kind TEXT NOT NULL,
			deleted_at TEXT,
			PRIMARY KEY (user_id, storage_id)
		);
		INSERT INTO entity_sources VALUES
			('source-a', 'user-a', NULL),
			('source-b', 'user-b', NULL);
		INSERT INTO user_storage_buckets VALUES
			('user-a', 'repo-session:session-a', 'repo_session', NULL),
			('user-a', 'exec:keep', 'execute', NULL),
			('user-b', 'repo-session:session-b', 'repo_session', NULL);
	`)
	const db = createD1FromSqlite(sqlite)
	const indexEnv = createInMemoryRepoSessionIndexEnv(db)
	const indexNamespace = indexEnv.REPO_SESSION_INDEX as unknown as {
		idFromName(name: string): DurableObjectId
		get(id: DurableObjectId): RepoSessionIndexRpc
	}
	const indexFor = (userId: string) =>
		indexNamespace.get(indexNamespace.idFromName(userId))
	await indexFor('user-a').insertSession({
		ownerId: ownerIdFromStored('user-a'),
		row: catalogSessionRow({
			id: 'session-a',
			user_id: ownerIdFromStored('user-a'),
			source_id: 'source-a',
		}),
	})
	await indexFor('user-b').insertSession({
		ownerId: ownerIdFromStored('user-b'),
		row: catalogSessionRow({
			id: 'session-b',
			user_id: ownerIdFromStored('user-b'),
			source_id: 'source-b',
		}),
	})

	await expect(
		deleteEntitySource(
			{ APP_DB: db, REPO_SESSION_INDEX: indexEnv.REPO_SESSION_INDEX },
			{ id: 'source-a', userId: ownerIdFromStored('user-a') },
		),
	).resolves.toBe(true)
	expect(
		sqlite
			.prepare(
				`SELECT user_id, storage_id, kind
				FROM user_storage_buckets
				ORDER BY user_id, storage_id`,
			)
			.all(),
	).toEqual([
		{
			user_id: ownerIdFromStored('user-a'),
			storage_id: 'exec:keep',
			kind: 'execute',
		},
		{
			user_id: ownerIdFromStored('user-b'),
			storage_id: 'repo-session:session-b',
			kind: 'repo_session',
		},
	])
	expect(
		await indexFor('user-a').listByUser({
			ownerId: ownerIdFromStored('user-a'),
		}),
	).toEqual([])
	expect(
		(
			await indexFor('user-b').listByUser({
				ownerId: ownerIdFromStored('user-b'),
			})
		).map((row) => row.id),
	).toEqual(['session-b'])
})

test('deleting a source clears failed snapshot writes before losing its ownership record', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		ALTER TABLE entity_sources ADD COLUMN deleting_at TEXT;
		INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id,
			manifest_path, source_root, created_at, updated_at)
		VALUES ('source-a', 'user-a', 'package', 'package-a', 'repo-a',
			'package.json', '/', '2026-06-24', '2026-06-24');
		CREATE TABLE published_bundle_artifacts (source_id TEXT, kv_key TEXT);
		CREATE TABLE org_transfer_published_bundle_keys (source_id TEXT, kv_key TEXT);
		CREATE TABLE committed_org_transfer_artifact_publications
			(source_id TEXT, published_commit TEXT, transfer_id TEXT);
		INSERT INTO committed_org_transfer_artifact_publications
			VALUES ('source-a', 'attempt', 'committed-transfer');
	`)
	const orphan = 'source-snapshot:v1:source-a:attempt:chunk:key:generation:0'
	const manifest = 'source-manifest-snapshot:v1:source-a:attempt'
	const transferredManifest =
		'org-transfer-artifacts:committed-transfer:' + manifest
	const transferredChunk = `${await publishedPayloadChunkPrefix(transferredManifest)}generation:0`
	const neighbor = 'source-snapshot:v1:source-ab:attempt:chunk:key:generation:0'
	const { kv, store } = createMemoryKvNamespace({
		[orphan]: 'chunk without a pointer',
		[manifest]: 'manifest',
		[transferredManifest]: 'transferred manifest',
		[transferredChunk]: 'transferred manifest chunk',
		[neighbor]: 'other source',
	})
	const source = { id: 'source-a', userId: ownerIdFromStored('user-a') }
	const db = createD1FromSqlite(sqlite)
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv }
	await expect(
		deleteEntitySource(env, { ...source, userId: ownerIdFromStored('user-b') }),
	).resolves.toBe(false)
	expect(store.has(orphan)).toBe(true)
	const failingEnv = {
		...env,
		BUNDLE_ARTIFACTS_KV: {
			...kv,
			delete: async () => {
				throw new Error('KV unavailable')
			},
		},
	}
	await expect(deleteEntitySource(failingEnv, source)).rejects.toThrow(
		'KV unavailable',
	)
	expect(await getEntitySourceById(db, source.id)).not.toBeNull()
	expect(
		sqlite
			.prepare('SELECT deleting_at FROM entity_sources WHERE id = ?')
			.get(source.id),
	).toMatchObject({ deleting_at: expect.any(String) })
	await expect(deleteEntitySource(env, source)).resolves.toBe(true)
	expect([...store.keys()]).toEqual([neighbor])
})

test('deleting a source removes failed reuse payloads but preserves referenced bundles', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		ALTER TABLE entity_sources ADD COLUMN deleting_at TEXT;
		INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id,
			manifest_path, source_root, created_at, updated_at)
		VALUES ('source-a', 'user-a', 'package', 'package-a', 'repo-a',
			'package.json', '/', '2026-06-24', '2026-06-24');
		CREATE TABLE published_bundle_artifacts (source_id TEXT, kv_key TEXT);
		CREATE TABLE org_transfer_published_bundle_keys (source_id TEXT, kv_key TEXT);
		CREATE TABLE committed_org_transfer_artifact_publications
			(source_id TEXT, published_commit TEXT, transfer_id TEXT);
	`)
	const retained = 'bundle-artifact:v1:source-a:old:module:.:main.ts'
	const transferBundle = 'org-transfer-artifacts:old:sha256:fixture:'
	const transferChunk = `${await publishedPayloadChunkPrefix(transferBundle)}generation:0`
	const orphan = 'bundle-artifact:v1:source-a:new:module:.:main.ts'
	const neighbor = 'bundle-artifact:v1:source-ab:new:module:.:main.ts'
	const retainedChunk =
		(await publishedPayloadChunkPrefix(retained)) + 'generation:0'
	const orphanChunk =
		(await publishedPayloadChunkPrefix(orphan)) + 'generation:0'
	sqlite
		.prepare('INSERT INTO published_bundle_artifacts VALUES (?, ?)')
		.run('source-a', retained)
	sqlite
		.prepare('INSERT INTO org_transfer_published_bundle_keys VALUES (?, ?)')
		.run('source-a', transferBundle)
	const { kv, store } = createMemoryKvNamespace({
		[retained]: 'referenced pointer',
		[retainedChunk]: 'referenced chunk',
		[orphan]: 'unreferenced pointer',
		[orphanChunk]: 'unreferenced chunk',
		[transferBundle]: 'superseded transfer bundle',
		[transferChunk]: 'superseded transfer chunk',
		[neighbor]: 'other source',
	})
	await expect(
		deleteEntitySource(
			{ APP_DB: createD1FromSqlite(sqlite), BUNDLE_ARTIFACTS_KV: kv },
			{ id: 'source-a', userId: ownerIdFromStored('user-a') },
		),
	).resolves.toBe(true)
	expect([...store.keys()]).toEqual([retained, retainedChunk, neighbor])
})

test('external reconcile selects token-pending packages and the daily backstop covers the fleet', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		INSERT INTO entity_sources (
 id,user_id,entity_kind,entity_id,repo_id,published_commit,indexed_commit,
 manifest_path,source_root,last_external_check_at,external_check_until,deleted_at,
 created_at,updated_at,publish_attempt_seq,published_attempt
 ) VALUES
			(
				'dormant', 'user-1', 'package', 'package-1', 'repo-1',
				'commit-1', NULL, 'package.json', '/', NULL, NULL, NULL,
				'2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z', 0, 0
			),
			(
				'pending', 'user-2', 'package', 'package-2', 'repo-2',
				'commit-2', NULL, 'package.json', '/',
				'2026-05-04T01:00:00.000Z', '2026-05-04T04:00:00.000Z', NULL,
				'2026-05-02T00:00:00.000Z', '2026-05-02T00:00:00.000Z', 0, 0
			),
			(
				'plain-repo', 'user-1', 'repo', 'repo-1', 'repo-3',
				'commit-3', NULL, 'package.json', '/', NULL, NULL,
				'2026-05-04T04:00:00.000Z',
				'2026-05-03T00:00:00.000Z', '2026-05-03T00:00:00.000Z', 0, 0
			);
	`)
	const db = createD1FromSqlite(sqlite)
	const before = '2026-05-04T01:55:00.000Z'
	sqlite.exec(
		'ALTER TABLE entity_sources ADD COLUMN requires_explicit_first_publish INTEGER NOT NULL DEFAULT 0',
	)
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, manifest_path, source_root,
			external_check_until, created_at, updated_at, requires_explicit_first_publish
		) VALUES (
			'draft', 'user-1', 'package', 'package-draft', 'repo-draft', 'package.json',
			'/', '2026-05-04T04:00:00.000Z', '2026-05-01T00:00:00.000Z',
			'2026-05-01T00:00:00.000Z', 1
		)
	`)

	const initial = await listEntitySourcesForExternalReconcile(db, {
		before,
		limit: 50,
	})
	expect(initial.map((row) => row.id)).toEqual(['pending'])

	const tokenExpiresAt = '2026-05-04T03:00:00.000Z'
	await markEntitySourcePendingExternalReconcile(db, {
		id: 'dormant',
		userId: ownerIdFromStored('user-1'),
		tokenExpiresAt,
	})
	const marked = sqlite
		.prepare(
			`SELECT external_check_until
			FROM entity_sources
			WHERE id = 'dormant' AND user_id = 'user-1'`,
		)
		.get() as { external_check_until: string }
	expect(marked.external_check_until).toBe(
		new Date(
			new Date(tokenExpiresAt).getTime() + externalReconcileGraceMs,
		).toISOString(),
	)

	const afterMint = await listEntitySourcesForExternalReconcile(db, {
		before,
		limit: 50,
	})
	expect(afterMint.map((row) => row.id)).toEqual(['dormant', 'pending'])

	const dailyBackstop = await listEntitySourcesForExternalReconcile(db, {
		before,
		limit: 50,
		includeAll: true,
	})
	expect(dailyBackstop.map((row) => row.id)).toEqual(['dormant', 'pending'])
	await updateEntitySource(db, {
		id: 'draft',
		userId: ownerIdFromStored('user-1'),
		publishedCommit: 'commit-draft',
	})
	const afterFirstPublish = await listEntitySourcesForExternalReconcile(db, {
		before,
		limit: 50,
	})
	expect(afterFirstPublish.map((row) => row.id)).toContain('draft')
})

test('revertEntitySourcePublishedCommitTo only reverts its publish attempt', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			indexed_commit, manifest_path, source_root, last_external_check_at,
			external_check_until, deleted_at, created_at, updated_at, published_attempt
		) VALUES (
			'source-1', 'user-1', 'package', 'package-1', 'repo-1',
			'commit-failed', NULL, 'package.json', '/', NULL,
			'2026-06-24T19:00:00.000Z', NULL,
			'2026-06-24T19:00:00.000Z', '2026-06-24T19:00:00.000Z', 3
		);
	`)
	const db = createD1FromSqlite(sqlite)
	const readSource = () =>
		sqlite
			.prepare(
				`SELECT published_commit, manifest_path, source_root, external_check_until
				FROM entity_sources WHERE id = 'source-1'`,
			)
			.get() as {
			published_commit: string | null
			manifest_path: string
			source_root: string
			external_check_until: string | null
		}

	expect(
		await revertEntitySourcePublishedCommitTo(db, {
			id: 'source-1',
			userId: ownerIdFromStored('user-1'),
			attempt: 3,
			previousCommit: null,
			previousServingCommit: null,
			previousHeldCommit: null,
			previousServedAssetsDigest: null,
			manifestPath: 'previous/package.json',
			sourceRoot: '/previous',
			externalCheckUntil: null,
		}),
	).toBe(true)
	expect(readSource()).toMatchObject({
		published_commit: null,
		manifest_path: 'previous/package.json',
		source_root: '/previous',
		external_check_until: null,
	})
	expect(
		sqlite
			.prepare(
				`SELECT published_attempt FROM entity_sources WHERE id = 'source-1'`,
			)
			.get(),
	).toEqual({ published_attempt: 3 })

	sqlite.exec(`
		UPDATE entity_sources
		SET published_commit = 'commit-concurrent',
			manifest_path = 'concurrent/package.json',
			source_root = '/concurrent',
			external_check_until = '2026-06-25T19:00:00.000Z',
			published_attempt = 4
		WHERE id = 'source-1'
	`)
	expect(
		await revertEntitySourcePublishedCommitTo(db, {
			id: 'source-1',
			userId: ownerIdFromStored('user-1'),
			attempt: 3,
			previousCommit: 'commit-previous',
			previousServingCommit: null,
			previousHeldCommit: null,
			previousServedAssetsDigest: null,
			manifestPath: 'previous/package.json',
			sourceRoot: '/previous',
			externalCheckUntil: null,
		}),
	).toBe(false)
	expect(readSource()).toMatchObject({
		published_commit: 'commit-concurrent',
		manifest_path: 'concurrent/package.json',
		source_root: '/concurrent',
		external_check_until: '2026-06-25T19:00:00.000Z',
	})
})

test('publish attempts increment and only the newer attempt can move the pointer', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			manifest_path, source_root, created_at, updated_at
		) VALUES
			('same', 'user-1', 'package', 'package-same', 'repo-same',
			 'base', 'package.json', '/', 'now', 'now'),
			('different', 'user-1', 'package', 'package-different', 'repo-different',
			 'base', 'package.json', '/', 'now', 'now');
	`)
	const db = createD1FromSqlite(sqlite)

	const sameAttempt1 = await claimEntitySourcePublishAttempt(db, {
		id: 'same',
		userId: ownerIdFromStored('user-1'),
	})
	const sameAttempt2 = await claimEntitySourcePublishAttempt(db, {
		id: 'same',
		userId: ownerIdFromStored('user-1'),
	})
	if (sameAttempt1 === null || sameAttempt2 === null) {
		throw new Error('Expected publish attempts for the live source.')
	}
	expect([sameAttempt1, sameAttempt2]).toEqual([1, 2])
	expect(
		await moveEntitySourcePublishedCommit(db, {
			id: 'same',
			userId: ownerIdFromStored('user-1'),
			attempt: sameAttempt1,
			expectedCommit: 'base',
			publishedCommit: 'same-commit',
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		}),
	).toBe(false)
	expect(
		sqlite
			.prepare(
				`SELECT published_commit, published_attempt
				FROM entity_sources WHERE id = 'same'`,
			)
			.get(),
	).toEqual({ published_commit: 'base', published_attempt: 0 })
	expect(
		await moveEntitySourcePublishedCommit(db, {
			id: 'same',
			userId: ownerIdFromStored('user-1'),
			attempt: sameAttempt2,
			expectedCommit: 'base',
			publishedCommit: 'same-commit',
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		}),
	).toBe(true)
	expect(
		await moveEntitySourcePublishedCommit(db, {
			id: 'same',
			userId: ownerIdFromStored('user-1'),
			attempt: sameAttempt1,
			expectedCommit: 'same-commit',
			publishedCommit: 'same-commit',
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		}),
	).toBe(false)

	const differentAttempt1 = await claimEntitySourcePublishAttempt(db, {
		id: 'different',
		userId: ownerIdFromStored('user-1'),
	})
	const differentAttempt2 = await claimEntitySourcePublishAttempt(db, {
		id: 'different',
		userId: ownerIdFromStored('user-1'),
	})
	if (differentAttempt1 === null || differentAttempt2 === null) {
		throw new Error('Expected publish attempts for the live source.')
	}
	expect(
		await moveEntitySourcePublishedCommit(db, {
			id: 'different',
			userId: ownerIdFromStored('user-1'),
			attempt: differentAttempt2,
			expectedCommit: 'base',
			publishedCommit: 'newer-commit',
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		}),
	).toBe(true)
	expect(
		await moveEntitySourcePublishedCommit(db, {
			id: 'different',
			userId: ownerIdFromStored('user-1'),
			attempt: differentAttempt1,
			expectedCommit: 'newer-commit',
			publishedCommit: 'older-commit',
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		}),
	).toBe(false)
	expect(
		sqlite
			.prepare(
				`SELECT published_commit, published_attempt
				FROM entity_sources WHERE id = 'different'`,
			)
			.get(),
	).toEqual({ published_commit: 'newer-commit', published_attempt: 2 })
})

test('publish pointer move rejects an expected-commit mismatch', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			manifest_path, source_root, created_at, updated_at,
			publish_attempt_seq, published_attempt
		) VALUES ('source-1', 'user-1', 'package', 'package-1', 'repo-1',
			'commit-c2', 'package.json', '/', 'now', 'now', 2, 2);
	`)
	const db = createD1FromSqlite(sqlite)
	const attempt = await claimEntitySourcePublishAttempt(db, {
		id: 'source-1',
		userId: ownerIdFromStored('user-1'),
	})
	if (attempt === null) throw new Error('Expected a publish attempt.')

	await expect(
		moveEntitySourcePublishedCommit(db, {
			id: 'source-1',
			userId: ownerIdFromStored('user-1'),
			attempt,
			expectedCommit: 'commit-p0',
			publishedCommit: 'commit-a',
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		}),
	).resolves.toBe(false)
	expect(
		sqlite
			.prepare(
				`SELECT published_commit FROM entity_sources WHERE id = 'source-1'`,
			)
			.get(),
	).toEqual({ published_commit: 'commit-c2' })
})

test('published pointer moves preserve omitted external-check deadlines and clear null deadlines', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			manifest_path, source_root, external_check_until, created_at, updated_at
		) VALUES ('source-deadline', 'user-1', 'package', 'package-1', 'repo-1',
			'commit-base', 'package.json', '/', '2026-10-01T00:00:00.000Z', 'now', 'now');
	`)
	const db = createD1FromSqlite(sqlite)
	const firstAttempt = await claimEntitySourcePublishAttempt(db, {
		id: 'source-deadline',
		userId: ownerIdFromStored('user-1'),
	})
	if (firstAttempt === null) throw new Error('Expected a publish attempt.')
	expect(
		await moveEntitySourcePublishedCommit(db, {
			id: 'source-deadline',
			userId: ownerIdFromStored('user-1'),
			attempt: firstAttempt,
			expectedCommit: 'commit-base',
			publishedCommit: 'commit-one',
			manifestPath: 'package.json',
			sourceRoot: '/',
		}),
	).toBe(true)
	expect(
		sqlite
			.prepare('SELECT external_check_until FROM entity_sources WHERE id = ?')
			.get('source-deadline'),
	).toEqual({ external_check_until: '2026-10-01T00:00:00.000Z' })

	const secondAttempt = await claimEntitySourcePublishAttempt(db, {
		id: 'source-deadline',
		userId: ownerIdFromStored('user-1'),
	})
	if (secondAttempt === null) throw new Error('Expected a publish attempt.')
	expect(
		await moveEntitySourcePublishedCommit(db, {
			id: 'source-deadline',
			userId: ownerIdFromStored('user-1'),
			attempt: secondAttempt,
			expectedCommit: 'commit-one',
			publishedCommit: 'commit-two',
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		}),
	).toBe(true)
	expect(
		sqlite
			.prepare('SELECT external_check_until FROM entity_sources WHERE id = ?')
			.get('source-deadline'),
	).toEqual({ external_check_until: null })
})

test('listEntitySourcesByIds batches ids into IN queries and skips missing rows', async () => {
	const sqlite = entitySourcesSqlite()
	for (const id of ['source-a', 'source-b', 'source-c']) {
		sqlite
			.prepare(
				`INSERT INTO entity_sources (
 id,user_id,entity_kind,entity_id,repo_id,published_commit,indexed_commit,
 manifest_path,source_root,last_external_check_at,external_check_until,deleted_at,
 created_at,updated_at,publish_attempt_seq,published_attempt
 ) VALUES
					(?, 'user-1', 'package', ?, ?, 'commit-1', NULL,
					'package.json', '/', NULL, NULL, NULL,
					'2026-09-10T00:00:00.000Z', '2026-09-10T00:00:00.000Z',
					0, 0)`,
			)
			.run(id, `package-${id}`, `repo-${id}`)
	}

	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries, maxBindings: 100 })

	expect(await listEntitySourcesByIds(db, [])).toEqual([])
	expect(queries).toEqual([])

	const loaded = await listEntitySourcesByIds(db, [
		'source-b',
		'source-missing',
		'source-a',
		'source-b',
	])
	expect(loaded.map((row) => row.id).sort()).toEqual(['source-a', 'source-b'])
	expect(loaded.find((row) => row.id === 'source-a')?.entity_id).toBe(
		'package-source-a',
	)
	expect(queries).toEqual([
		'SELECT * FROM entity_sources WHERE id IN (?, ?, ?) AND deleted_at IS NULL',
	])

	const manyIds = Array.from({ length: 101 }, (_, index) => `missing-${index}`)
	await listEntitySourcesByIds(db, manyIds)
	expect(
		queries.filter((query) => query.includes('WHERE id IN (')).length,
	).toBe(3)
})

test('listEntitySourcesByIdsForUser scopes by user_id and skips other users', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite
		.prepare(
			`INSERT INTO entity_sources (
 id,user_id,entity_kind,entity_id,repo_id,published_commit,indexed_commit,
 manifest_path,source_root,last_external_check_at,external_check_until,deleted_at,
 created_at,updated_at,publish_attempt_seq,published_attempt
 ) VALUES
				('source-mine', 'user-1', 'package', 'package-mine', 'repo-mine',
				'commit-1', NULL, 'package.json', '/', NULL, NULL, NULL,
				'2026-09-10T00:00:00.000Z', '2026-09-10T00:00:00.000Z',
				0, 0)`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO entity_sources (
 id,user_id,entity_kind,entity_id,repo_id,published_commit,indexed_commit,
 manifest_path,source_root,last_external_check_at,external_check_until,deleted_at,
 created_at,updated_at,publish_attempt_seq,published_attempt
 ) VALUES
				('source-theirs', 'user-2', 'package', 'package-theirs', 'repo-theirs',
				'commit-1', NULL, 'package.json', '/', NULL, NULL, NULL,
				'2026-09-10T00:00:00.000Z', '2026-09-10T00:00:00.000Z',
				0, 0)`,
		)
		.run()

	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries, maxBindings: 100 })

	expect(
		await listEntitySourcesByIdsForUser(db, {
			userId: ownerIdFromStored('user-1'),
			ids: [],
		}),
	).toEqual([])
	expect(queries).toEqual([])

	const loaded = await listEntitySourcesByIdsForUser(db, {
		userId: ownerIdFromStored('user-1'),
		ids: ['source-mine', 'source-theirs', 'source-missing', 'source-mine'],
	})
	expect(loaded.map((row) => row.id)).toEqual(['source-mine'])
	expect(queries).toEqual([
		'SELECT * FROM entity_sources WHERE user_id = ? AND id IN (?, ?, ?) AND deleted_at IS NULL',
	])

	const manyIds = Array.from({ length: 100 }, (_, index) => `missing-${index}`)
	await listEntitySourcesByIdsForUser(db, {
		userId: ownerIdFromStored('user-1'),
		ids: manyIds,
	})
	expect(
		queries.filter((query) => query.includes('WHERE user_id = ? AND id IN ('))
			.length,
	).toBe(3)
})

test.each([false, true])(
	'restoring an interrupted publish restores its serving state (artifacts advanced: %s)',
	async (advanced) => {
		const sqlite = entitySourcesSqlite()
		sqlite.exec(emptyArtifactPublicationsViewSql)
		sqlite.exec(`
 INSERT INTO entity_sources(id,user_id,entity_kind,entity_id,repo_id,published_commit,serving_commit,held_commit,assets_manifest_digest,pending_assets_digest,manifest_path,source_root,created_at,updated_at,published_attempt)
 VALUES('s','org','package','app','repo','C','A','B','D0','D2','package.json','/','now','now',3);
 `)
		const db = createD1FromSqlite(sqlite)
		const source = { id: 's', userId: ownerIdFromStored('org') }
		if (advanced) {
			expect(
				await advanceEntitySourceServingCommit(db, { ...source, commit: 'C' }),
			).toBe(true)
			expect(await readEntitySourceById(db, 's')).toMatchObject({
				serving_commit: 'C',
				held_commit: null,
				assets_manifest_digest: 'D2',
			})
		}
		expect(
			await revertEntitySourcePublishedCommitTo(db, {
				...source,
				attempt: 3,
				previousCommit: 'B',
				previousAssetsDigest: 'D1',
				previousServingCommit: 'A',
				previousHeldCommit: 'B',
				previousServedAssetsDigest: 'D0',
				manifestPath: 'package.json',
				sourceRoot: '/',
				externalCheckUntil: null,
			}),
		).toBe(true)
		expect(await readEntitySourceById(db, 's')).toMatchObject({
			serving_commit: 'A',
			held_commit: 'B',
			assets_manifest_digest: 'D0',
			published_commit: 'B',
			pending_assets_digest: 'D1',
		})
		expect(
			await advanceEntitySourceServingCommit(db, { ...source, commit: 'B' }),
		).toBe(true)
		expect(await readEntitySourceById(db, 's')).toMatchObject({
			serving_commit: 'B',
			assets_manifest_digest: 'D1',
		})
		sqlite.exec(
			"UPDATE entity_sources SET published_commit='no-media',pending_assets_digest=''",
		)
		expect(
			await advanceEntitySourceServingCommit(db, {
				...source,
				commit: 'no-media',
			}),
		).toBe(true)
		expect(
			(await readEntitySourceById(db, 's'))?.assets_manifest_digest,
		).toBeUndefined()
		sqlite.close()
	},
)

test('reverting a failed publish only moves the pointer while the failed commit still holds it', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			manifest_path, source_root, created_at, updated_at
		) VALUES (
			'source-1', 'user-1', 'package', 'package-1', 'repo-1', 'commit-failed',
			'package.json', '/', '2026-06-24T19:00:00.000Z', '2026-06-24T19:00:00.000Z'
		);
	`)
	const db = createD1FromSqlite(sqlite)
	const userId = ownerIdFromStored('user-1')
	const readPointer = () =>
		(
			sqlite
				.prepare(`SELECT published_commit FROM entity_sources WHERE id = ?`)
				.get('source-1') as { published_commit: string }
		).published_commit

	// A newer publish already owns the pointer: leave it alone.
	expect(
		await revertEntitySourcePublishedCommit(db, {
			id: 'source-1',
			userId,
			failedCommit: 'commit-other',
		}),
	).toBeNull()
	expect(readPointer()).toBe('commit-failed')

	// An overlapping attempt served or held the commit before rollback.
	for (const pointer of ['serving_commit', 'held_commit']) {
		sqlite.exec(`UPDATE entity_sources SET ${pointer} = 'commit-failed'`)
		expect(
			await revertEntitySourcePublishedCommit(db, {
				id: 'source-1',
				userId,
				failedCommit: 'commit-failed',
			}),
		).toBeNull()
		expect(readPointer()).toBe('commit-failed')
		sqlite.exec(`UPDATE entity_sources SET ${pointer} = NULL`)
	}

	// Until the first build succeeds there is no built commit to restore.
	const revertFailed = () =>
		revertEntitySourcePublishedCommit(db, {
			id: 'source-1',
			userId,
			failedCommit: 'commit-failed',
		})
	expect(await revertFailed()).toBeNull()
	expect(readPointer()).toBe('commit-failed')

	// A second publish overtakes the first while it is still building.
	sqlite.exec(`UPDATE entity_sources
		SET serving_commit = 'commit-good', published_commit = 'commit-newer'`)
	expect(await revertFailed()).toBeNull()
	expect(readPointer()).toBe('commit-newer')
	expect(
		await revertEntitySourcePublishedCommit(db, {
			id: 'source-1',
			userId,
			failedCommit: 'commit-newer',
		}),
	).toBe('commit-good')
	expect(readPointer()).toBe('commit-good')

	// A built candidate awaiting approval stays available for approval.
	sqlite.exec(`UPDATE entity_sources
		SET held_commit = 'commit-held', published_commit = 'commit-failed'`)
	expect(await revertFailed()).toBe('commit-held')
	expect(readPointer()).toBe('commit-held')
})

test('readEntitySourceById sees a publish that lands after the request first read the source', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(emptyArtifactPublicationsViewSql)
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			manifest_path, source_root, created_at, updated_at
		) VALUES (
			'source-1', 'user-a', 'package', 'pkg-1', 'repo-1', 'pub-1',
			'package.json', '/', '2026-06-24T19:00:00.000Z', '2026-06-24T19:00:00.000Z'
		);
	`)
	const db = createD1FromSqlite(sqlite)

	const commits = await runWithRequestContext(
		new Request('https://kody.test/@kent/notes/icon/pub-1'),
		async () => {
			const before = await getEntitySourceById(db, 'source-1')
			sqlite.exec(
				`UPDATE entity_sources SET published_commit = 'pub-2' WHERE id = 'source-1'`,
			)
			return [
				before?.published_commit,
				(await getEntitySourceById(db, 'source-1'))?.published_commit,
				(await readEntitySourceById(db, 'source-1'))?.published_commit,
			]
		},
	)

	expect(commits).toEqual(['pub-1', 'pub-1', 'pub-2'])
})

test('a reconcile scan clears only the horizon it observed, not one a newer push extended', async () => {
	const sqlite = entitySourcesSqlite()
	sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			manifest_path, source_root, external_check_until, created_at, updated_at
		) VALUES ('source-horizon', 'user-1', 'package', 'package-1', 'repo-1',
			'commit-base', 'package.json', '/', '2026-10-02T00:00:00.000Z', 'now', 'now');
	`)
	const db = createD1FromSqlite(sqlite)
	const userId = ownerIdFromStored('user-1')
	const horizon = () =>
		sqlite
			.prepare('SELECT external_check_until FROM entity_sources WHERE id = ?')
			.get('source-horizon')
	await updateEntitySource(db, {
		id: 'source-horizon',
		userId,
		clearExternalCheckUntilIf: '2026-10-01T00:00:00.000Z',
	})
	expect(horizon()).toEqual({
		external_check_until: '2026-10-02T00:00:00.000Z',
	})
	await updateEntitySource(db, {
		id: 'source-horizon',
		userId,
		clearExternalCheckUntilIf: '2026-10-02T00:00:00.000Z',
	})
	expect(horizon()).toEqual({ external_check_until: null })
})
