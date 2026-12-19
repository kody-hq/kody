import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { communityForksTableSql } from '#worker/community/community-forks-test-schema.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	getFollowPushPending,
	settleFollowPushWindow,
	upsertFollowPushPending,
} from './repo.ts'

function migratedPushWindows() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE follows (
			id TEXT PRIMARY KEY NOT NULL,
			target_kind TEXT NOT NULL,
			target_id TEXT NOT NULL,
			status TEXT NOT NULL,
			creator_user_id TEXT NOT NULL,
			creator_profile_id TEXT,
			published_enabled INTEGER NOT NULL,
			pushed_enabled INTEGER NOT NULL,
			updated_at TEXT NOT NULL
		);
		INSERT INTO follows VALUES (
			'follow-1', 'package', 'pkg-1', 'active', 'creator', NULL, 1, 1,
			'2026-10-14T23:55:00.000Z'
		);
		CREATE TABLE follow_push_pending (
			target_kind TEXT NOT NULL,
			target_id TEXT NOT NULL,
			window_started_at TEXT NOT NULL,
			before_commit TEXT,
			after_commit TEXT,
			ref TEXT NOT NULL,
			commits_json TEXT NOT NULL,
			total_commits_count INTEGER NOT NULL,
			updated_at TEXT NOT NULL,
			PRIMARY KEY (target_kind, target_id)
		);
		INSERT INTO follow_push_pending (
			target_kind, target_id, window_started_at, before_commit, after_commit,
			ref, commits_json, total_commits_count, updated_at
		) VALUES (
			'package', 'pkg-1', '2026-10-15T00:00:00.000Z', 'a', 'b',
			'refs/heads/main', '[]', 0, '2026-10-15T00:00:00.000Z'
		);
	`)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0152-follow-push-pending-revision.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const row = sqlite
		.prepare(
			`SELECT revision FROM follow_push_pending
			 WHERE target_kind = 'package' AND target_id = 'pkg-1'`,
		)
		.get() as { revision: number }
	expect(row.revision).toBe(0)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0153-follow-push-pending-generation.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const withGeneration = sqlite
		.prepare(
			`SELECT revision, generation FROM follow_push_pending
			 WHERE target_kind = 'package' AND target_id = 'pkg-1'`,
		)
		.get() as { revision: number; generation: string }
	expect(withGeneration).toEqual({ revision: 0, generation: '' })
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0476-follow-push-successor.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	return sqlite
}

test('follow push revision, generation and successor migrations preserve existing windows', () => {
	const sqlite = migratedPushWindows()
	expect(
		sqlite
			.prepare(
				'SELECT after_commit, successor_json, delivery_started FROM follow_push_pending',
			)
			.get(),
	).toEqual({ after_commit: 'b', successor_json: null, delivery_started: 0 })
})

test('a push edit preserves the publication revision until published delivery changes', () => {
	const sqlite = migratedPushWindows()
	const read = () => sqlite.prepare('SELECT published_since FROM follows').get()
	expect(read()).toEqual({ published_since: null })
	sqlite.exec(
		`UPDATE follows SET pushed_enabled = 0, updated_at = '2026-10-15T00:00:00.000Z'`,
	)
	expect(read()).toEqual({ published_since: '2026-10-14T23:55:00.000Z' })
	sqlite.exec(`UPDATE follows SET pushed_enabled = 1, published_enabled = 0,
		updated_at = '2026-10-15T00:01:00.000Z'`)
	expect(read()).toEqual({ published_since: null })
})

function mixedPushWorkers() {
	const sqlite = migratedPushWindows()
	const db = createD1FromSqlite(sqlite)
	const read = async () => {
		const row = await getFollowPushPending(db, {
			targetKind: 'package',
			targetId: 'pkg-1',
		})
		if (!row) throw new Error('Missing pending window')
		return row
	}
	const recipients = () =>
		sqlite
			.prepare(
				'SELECT after_commit FROM follow_push_recipients ORDER BY window_started_at',
			)
			.all()
			.map((row) => row['after_commit'])
	// Exercise the previous worker's CAS, which does not set an audience tag.
	const legacyWrite = sqlite.prepare(`UPDATE follow_push_pending SET
		window_started_at = ?, before_commit = 'c', after_commit = 'd',
		ref = 'refs/heads/main', commits_json = '[]', total_commits_count = 1,
		updated_at = '2026-10-15T00:06:00.000Z', revision = revision + 1
		WHERE target_kind = 'package' AND target_id = 'pkg-1' AND revision = ? AND generation = ?`)
	return { sqlite, db, read, recipients, legacyWrite }
}

test('a losing legacy adoption does not leave recipient state on another revision', async () => {
	const { db, read, recipients, legacyWrite } = mixedPushWorkers()
	const stale = await read()
	expect(
		legacyWrite.run(
			'2026-10-15T00:06:00.000Z',
			stale.revision,
			stale.generation,
		).changes,
	).toBe(1)
	expect(await settleFollowPushWindow(db, stale, async () => true)).toBe(false)
	expect(await upsertFollowPushPending(db, stale, stale)).toBe(false)
	expect(recipients()).toEqual([])
})

test('a legacy replacement gets its own audience on the next maintenance tick', async () => {
	const { db, read, recipients, legacyWrite } = mixedPushWorkers()
	const original = await read()
	expect(await upsertFollowPushPending(db, original, original)).toBe(true)
	const captured = await read()
	expect(recipients()).toEqual(['b'])
	expect(
		legacyWrite.run(
			'2026-10-15T00:06:00.000Z',
			captured.revision,
			captured.generation,
		).changes,
	).toBe(1)
	expect(recipients()).toEqual([])
	expect(
		await settleFollowPushWindow(db, await read(), async () => {
			expect(recipients()).toEqual(['d'])
			return true
		}),
	).toBe(true)
})

test('an older worker cannot erase a frozen successor and its rollover survives the old lease', async () => {
	const { sqlite, db, read, recipients, legacyWrite } = mixedPushWorkers()
	const original = await read()
	const started = '2026-10-15T00:06:00.000Z'
	const successor = {
		windowStartedAt: started,
		beforeCommit: 'b',
		afterCommit: 'c',
		ref: original.ref,
		commits: [],
		totalCommitsCount: 1,
		updatedAt: started,
	}
	expect(
		await upsertFollowPushPending(db, { ...original, successor }, original),
	).toBe(true)
	expect(
		await settleFollowPushWindow(db, await read(), async (claimed) => {
			const staleDelete = sqlite.prepare(`DELETE FROM follow_push_pending WHERE
			target_kind = 'package' AND target_id = 'pkg-1' AND revision = ? AND generation = ?`)
			expect(
				staleDelete.run(claimed.revision, claimed.generation).changes,
			).toBe(0)
			expect(
				legacyWrite.run(
					claimed.windowStartedAt,
					claimed.revision,
					claimed.generation,
				).changes,
			).toBe(0)
			expect(recipients()).toEqual(['b', 'c'])
			expect(
				legacyWrite.run(started, claimed.revision, claimed.generation).changes,
			).toBe(1)
			return true
		}),
	).toBe(false)
	const first = await read()
	expect(first.afterCommit).toBe('c')
	expect(first.successor?.afterCommit).toBe('d')
	expect(first.successor?.windowStartedAt).toBe('2026-10-15T00:06:00.001Z')
	expect(recipients()).toEqual(['c', 'd'])
	expect(await settleFollowPushWindow(db, first, async () => true)).toBe(true)
	expect((await read()).afterCommit).toBe('d')
	expect(recipients()).toEqual(['d'])
	expect(await settleFollowPushWindow(db, await read(), async () => true)).toBe(
		true,
	)
	expect(recipients()).toEqual([])
})

test('fork backfill stores personal org id and keeps the person as creator', () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE users (
			stable_user_id TEXT,
			personal_org_id TEXT
		);
		CREATE TABLE community_listings (
			id TEXT PRIMARY KEY,
			owner_user_id TEXT,
			package_id TEXT,
			name TEXT,
			deleted_at TEXT
		);
		${communityForksTableSql};
		INSERT INTO users (stable_user_id, personal_org_id) VALUES
			('person-distinct', 'org-personal'),
			('person-equal', 'person-equal'),
			('person-blank', '   ');
		INSERT INTO community_listings (
			id, owner_user_id, package_id, name, deleted_at
		) VALUES
			('listing-distinct', 'org-owner', 'pkg-distinct', '@ada/notes', NULL),
			('listing-equal', 'org-owner', 'pkg-equal', '@ada/equal', NULL),
			('listing-blank', 'org-owner', 'pkg-blank', '@ada/blank', NULL),
			('listing-legacy', 'org-owner', 'pkg-legacy', '@ada/legacy', NULL),
			('listing-deleted', 'org-owner', 'pkg-deleted', '@ada/gone', '2026-01-01');
		INSERT INTO community_forks (id, listing_id, forker_user_id, created_at, origin_commit, forked_package_id, forked_source_id, target_kody_id) VALUES
			('fork-distinct', 'listing-distinct', 'person-distinct', '2026-10-01T00:00:00.000Z', 'c', 'p', 's', 'k'),
			('fork-equal', 'listing-equal', 'person-equal', '2026-10-01T00:00:00.000Z', 'c', 'p', 's', 'k'),
			('fork-blank', 'listing-blank', 'person-blank', '2026-10-01T00:00:00.000Z', 'c', 'p', 's', 'k'),
			('fork-legacy', 'listing-legacy', 'person-missing', '2026-10-01T00:00:00.000Z', 'c', 'p', 's', 'k'),
			('fork-deleted', 'listing-deleted', 'person-distinct', '2026-10-01T00:00:00.000Z', 'c', 'p', 's', 'k');
	`)
	sqlite.exec(
		readFileSync(
			new URL('../../migrations/0149-follows.sql', import.meta.url),
			'utf8',
		),
	)
	const rows = sqlite
		.prepare(
			`SELECT id, follower_org_id, creator_user_id, target_id
			 FROM follows
			 ORDER BY id`,
		)
		.all() as Array<{
		id: string
		follower_org_id: string
		creator_user_id: string
		target_id: string
	}>
	expect(rows).toEqual([
		{
			id: 'fork-fork-blank',
			follower_org_id: 'person-blank',
			creator_user_id: 'person-blank',
			target_id: 'pkg-blank',
		},
		{
			id: 'fork-fork-distinct',
			follower_org_id: 'org-personal',
			creator_user_id: 'person-distinct',
			target_id: 'pkg-distinct',
		},
		{
			id: 'fork-fork-equal',
			follower_org_id: 'person-equal',
			creator_user_id: 'person-equal',
			target_id: 'pkg-equal',
		},
		{
			id: 'fork-fork-legacy',
			follower_org_id: 'person-missing',
			creator_user_id: 'person-missing',
			target_id: 'pkg-legacy',
		},
	])
})
