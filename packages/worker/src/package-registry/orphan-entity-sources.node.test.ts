import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	cleanupOrphanedPackageEntitySources,
	listOrphanedPackageEntitySources,
	orphanedEntitySourcesMaxSourceIds,
} from './orphan-entity-sources.ts'

const at = '2026-12-07T00:00:00.000Z'
const recent = '2026-12-12T11:45:00.000Z'
const later = '2026-12-12T12:00:00.000Z'

function seed() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec('PRAGMA foreign_keys = OFF')

	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, tags_json, source_id, has_app, has_skills, hidden, is_private, created_at, updated_at, deleted_at)
		VALUES (?, 'user-1', ?, ?, '', '[]', ?, 0, 0, 0, 1, ?, ?, ?)`,
	)
	insertPackage.run('pkg-live', '@user/live', 'live', 'src-live', at, at, null)
	insertPackage.run('pkg-soft', '@user/soft', 'soft', 'src-soft', at, at, at)
	insertPackage.run(
		'pkg-entity-match',
		'@user/entity-match',
		'entity-match',
		'src-different',
		at,
		at,
		null,
	)

	sqlite
		.prepare(
			`INSERT INTO community_forks (id, listing_id, forker_user_id, origin_commit, forked_package_id, forked_source_id, target_kody_id)
			VALUES ('fork-1', 'listing-1', 'user-1', 'commit-1', 'pkg-fork-1', 'src-fork-1', 'fork-one')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO community_forks (id, listing_id, forker_user_id, origin_commit, forked_package_id, forked_source_id, target_kody_id)
			VALUES ('fork-2', 'listing-2', 'user-1', 'commit-2', 'pkg-fork-2', 'src-fork-other', 'fork-two')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO community_fork_claims (owner_id, listing_id, claim_id, requested_kody_id, started_at, expires_at)
			VALUES ('user-forking', 'listing-3', 'claim-1', 'fork-three', ?, '2026-12-12T12:10:00.000Z')`,
		)
		.run(at)

	const insertSource = sqlite.prepare(
		`INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			serving_commit, indexed_commit, manifest_path, source_root,
			created_at, updated_at, deleted_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'package.json', '.', ?, ?, ?)`,
	)
	const source = (
		id: string,
		entityId: string,
		options: {
			userId?: string
			entityKind?: string
			publishedCommit?: string | null
			servingCommit?: string | null
			createdAt?: string
			updatedAt?: string
			deletedAt?: string | null
		} = {},
	) =>
		insertSource.run(
			id,
			options.userId ?? 'user-1',
			options.entityKind ?? 'package',
			entityId,
			`repo-${id}`,
			options.publishedCommit === undefined
				? 'abc123'
				: options.publishedCommit,
			options.servingCommit === undefined ? 'abc123' : options.servingCommit,
			options.createdAt ?? at,
			options.updatedAt ?? at,
			options.deletedAt ?? null,
		)

	// True orphans (older than 60m grace window)
	source('src-orphan-1', 'pkg-orphan-1', { userId: 'user-2' })
	source('src-orphan-2', 'pkg-orphan-2', {
		userId: 'user-3',
		publishedCommit: null,
		servingCommit: null,
	})
	// Recently created/updated source (within 60m grace window — e.g. in-flight save/fork/copy)
	source('src-in-flight', 'pkg-in-flight', {
		createdAt: recent,
		updatedAt: recent,
	})
	// Older unclaimed source owned by a user with an active community_fork_claims lease
	source('src-fork-claimed', 'pkg-fork-claimed', { userId: 'user-forking' })
	// Claimed by live package (source_id + entity_id)
	source('src-live', 'pkg-live')
	// Claimed by soft-deleted package (must not be treated as orphan)
	source('src-soft', 'pkg-soft')
	// Claimed by live package via entity_id even with different source_id
	source('src-by-entity', 'pkg-entity-match')
	// Claimed by community_forks (via forked_source_id or forked_package_id)
	source('src-fork-1', 'pkg-fork-1')
	source('src-fork-by-pkg', 'pkg-fork-2')
	// Already soft-deleted entity_sources row
	source('src-deleted', 'pkg-deleted', { deletedAt: at })
	// Non-package entity_kind
	source('src-repo-kind', 'repo-only', { entityKind: 'repo' })

	return sqlite
}

function sourceState(sqlite: DatabaseSync) {
	return sqlite
		.prepare(
			'SELECT id, published_commit, serving_commit, deleted_at FROM entity_sources ORDER BY id',
		)
		.all()
		.map((row) => ({
			id: String(row.id),
			publishedCommit:
				row.published_commit == null ? null : String(row.published_commit),
			servingCommit:
				row.serving_commit == null ? null : String(row.serving_commit),
			deletedAt: row.deleted_at == null ? null : String(row.deleted_at),
		}))
}

test('lists only live package entity_sources past grace window with no saved_packages or community_forks claim', async () => {
	const sqlite = seed()
	expect(
		await listOrphanedPackageEntitySources(createD1FromSqlite(sqlite), {
			now: () => later,
		}),
	).toEqual([
		{
			id: 'src-orphan-1',
			userId: 'user-2',
			entityId: 'pkg-orphan-1',
			hasPublishedCommit: true,
			hasServingCommit: true,
			createdAt: at,
			updatedAt: at,
		},
		{
			id: 'src-orphan-2',
			userId: 'user-3',
			entityId: 'pkg-orphan-2',
			hasPublishedCommit: false,
			hasServingCommit: false,
			createdAt: at,
			updatedAt: at,
		},
	])
})

test('preview mutates nothing; apply soft-deletes only orphan rows while preserving history columns and in-flight sources', async () => {
	const sqlite = seed()
	const env = { APP_DB: createD1FromSqlite(sqlite) } as unknown as Env
	const before = sourceState(sqlite)

	const preview = await cleanupOrphanedPackageEntitySources({
		env,
		apply: false,
		now: () => later,
	})
	expect(preview).toMatchObject({
		applied: false,
		softDeletedCount: 0,
		skippedCount: 0,
	})
	expect(preview.orphans.map((o) => o.id)).toEqual([
		'src-orphan-1',
		'src-orphan-2',
	])
	expect(sourceState(sqlite)).toEqual(before)

	const applied = await cleanupOrphanedPackageEntitySources({
		env,
		apply: true,
		now: () => later,
	})
	expect(applied).toMatchObject({
		applied: true,
		softDeletedCount: 2,
		skippedCount: 0,
	})

	const after = sourceState(sqlite)
	expect(after.find((row) => row.id === 'src-orphan-1')).toEqual({
		id: 'src-orphan-1',
		publishedCommit: 'abc123',
		servingCommit: 'abc123',
		deletedAt: later,
	})
	expect(after.find((row) => row.id === 'src-orphan-2')).toEqual({
		id: 'src-orphan-2',
		publishedCommit: null,
		servingCommit: null,
		deletedAt: later,
	})
	// Non-orphans, active fork leases, and in-flight sources remain untouched
	for (const id of [
		'src-in-flight',
		'src-fork-claimed',
		'src-live',
		'src-soft',
		'src-by-entity',
		'src-fork-1',
		'src-fork-by-pkg',
		'src-repo-kind',
	]) {
		expect(after.find((row) => row.id === id)?.deletedAt).toBeNull()
	}
	expect(after.find((row) => row.id === 'src-deleted')?.deletedAt).toBe(at)
})

test('sourceIds restricts cleanup to matching orphans, ignores non-orphans, and stays within D1 bind limits at max size', async () => {
	const sqlite = seed()
	const env = { APP_DB: createD1FromSqlite(sqlite) } as unknown as Env

	const maxIds = Array.from(
		{ length: orphanedEntitySourcesMaxSourceIds },
		(_, index) => (index === 0 ? 'src-orphan-1' : `missing-${index}`),
	)
	const applied = await cleanupOrphanedPackageEntitySources({
		env,
		apply: true,
		sourceIds: maxIds,
		now: () => later,
	})
	expect(applied).toMatchObject({
		applied: true,
		softDeletedCount: 1,
		skippedCount: 0,
	})
	expect(applied.orphans.map((o) => o.id)).toEqual(['src-orphan-1'])
	const after = sourceState(sqlite)
	expect(after.find((row) => row.id === 'src-orphan-1')?.deletedAt).toBe(later)
	expect(after.find((row) => row.id === 'src-orphan-2')?.deletedAt).toBeNull()
	expect(after.find((row) => row.id === 'src-live')?.deletedAt).toBeNull()
})

test('atomically skips an orphan if a saved_packages row claims it right before UPDATE', async () => {
	const sqlite = seed()
	const baseDb = createD1FromSqlite(sqlite)
	let injected = false
	const racingDb = new Proxy(baseDb, {
		get(target, prop, receiver) {
			if (prop === 'prepare') {
				return (sql: string) => {
					const stmt = target.prepare(sql)
					if (!injected && sql.includes('UPDATE entity_sources')) {
						injected = true
						sqlite
							.prepare(
								`INSERT INTO saved_packages (id, user_id, name, kody_id, description, tags_json, source_id, has_app, has_skills, hidden, is_private, created_at, updated_at, deleted_at)
								VALUES ('pkg-orphan-1', 'user-2', '@user2/reclaimed', 'reclaimed', '', '[]', 'src-orphan-1', 0, 0, 0, 1, ?, ?, NULL)`,
							)
							.run(later, later)
					}
					return stmt
				}
			}
			return Reflect.get(target, prop, receiver)
		},
	})

	const result = await cleanupOrphanedPackageEntitySources({
		env: { APP_DB: racingDb } as unknown as Env,
		apply: true,
		sourceIds: ['src-orphan-1'],
		now: () => later,
	})
	expect(result).toMatchObject({
		applied: true,
		softDeletedCount: 0,
		skippedCount: 1,
	})
	expect(
		sourceState(sqlite).find((row) => row.id === 'src-orphan-1')?.deletedAt,
	).toBeNull()
})
