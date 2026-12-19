import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { listPreviouslyServedPackageAppCommits } from './package-app-served-commits.ts'

function fixture(published: string | null = null) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at
		) VALUES ('source', 'owner', 'package', 'package', 'repo', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		)
		.run(published)
	sqlite.exec(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, has_app)
		VALUES ('package', 'owner', '@owner/app', 'app', 'Test app', 'source', 1)`,
	)
	const db = createD1FromSqlite(sqlite)
	return {
		sqlite,
		publish(commit: string) {
			sqlite
				.prepare('UPDATE entity_sources SET published_commit = ?')
				.run(commit)
		},
		advance(commit: string) {
			sqlite.prepare('UPDATE entity_sources SET serving_commit = ?').run(commit)
		},
		approve(commit: string) {
			sqlite
				.prepare(
					`INSERT INTO package_capability_approvals (
					id, package_id, owner_user_id, published_commit, fingerprint, capability_set_json,
					approved_by_user_id, approved_at, created_at
				) VALUES (?, 'package', 'owner', ?, 'empty', '[]', 'owner', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
				)
				.run(commit, commit)
		},
		listWithPublications(currentCommit: string, publicOnly = false) {
			return listPreviouslyServedPackageAppCommits(db, {
				packageId: 'package',
				ownerUserId: 'owner',
				currentCommit,
				publicOnly,
				sourceId: 'source',
			})
		},
		async list(currentCommit: string, publicOnly = false) {
			const rows = await this.listWithPublications(currentCommit, publicOnly)
			return rows.map(({ publishedCommit }) => publishedCommit)
		},
	}
}

test('records the first published commit even with a null serving pointer', async () => {
	const app = fixture()
	await expect(app.list('current')).resolves.toEqual([])
	app.publish('first')
	await expect(app.list('current')).resolves.toEqual(['first'])
	app.advance('first')
	await expect(app.list('current')).resolves.toEqual(['first'])
	await expect(app.list('current', true)).resolves.toEqual([])
})

test('public history includes the go-public and approved promotion commits, not private or pending commits', async () => {
	const app = fixture('private')
	await expect(app.list('current')).resolves.toEqual(['private'])
	app.advance('private')
	app.publish('goes-public')
	app.advance('goes-public')
	app.approve('goes-public')
	app.sqlite.exec(
		"UPDATE saved_packages SET is_internet_visible = 1 WHERE updated_at = 'stale'",
	)
	await expect(app.list('current', true)).resolves.toEqual([])
	app.sqlite.exec('UPDATE saved_packages SET is_internet_visible = 1')
	app.publish('pending')
	app.approve('pending')
	await expect(app.list('current', true)).resolves.toEqual(['goes-public'])
	app.advance('pending')
	expect(await app.list('current', true)).toEqual(
		expect.arrayContaining(['goes-public', 'pending']),
	)
	await expect(app.list('pending', true)).resolves.toEqual(['goes-public'])
	expect(await app.list('pending')).toEqual(
		expect.arrayContaining(['goes-public', 'private']),
	)
	expect(await app.list('current')).toHaveLength(3)

	app.publish('unapproved')
	app.advance('unapproved')
	expect(await app.list('current', true)).not.toContain('unapproved')
})

test('keeps only twenty history rows and returns the five newest distinct previous commits', async () => {
	const app = fixture()
	for (let index = 1; index <= 25; index++) {
		const commit = String(index).padStart(2, '0')
		app.publish(commit)
		app.sqlite
			.prepare(
				'UPDATE package_app_served_commits SET served_at = ? WHERE published_commit = ?',
			)
			.run(`2026-01-${commit}T00:00:00.000Z`, commit)
	}
	expect(
		app.sqlite
			.prepare('SELECT COUNT(*) AS count FROM package_app_served_commits')
			.get(),
	).toMatchObject({ count: 20 })
	await expect(app.list('25')).resolves.toEqual(['24', '23', '22', '21', '20'])
})

test.each([false, true])(
	'approval records an already-effective commit for public lookback (serving pointer: %s)',
	async (hasServingPointer) => {
		const app = fixture('live')
		if (hasServingPointer) app.advance('live')
		app.sqlite.exec('UPDATE saved_packages SET is_internet_visible = 1')
		await expect(app.list('next', true)).resolves.toEqual([])
		app.approve('live')
		await expect(app.list('next', true)).resolves.toEqual(['live'])
		app.publish('next')
		app.advance('next')
		await expect(app.list('next', true)).resolves.toEqual(['live'])
	},
)

test('changing the owner clears the package history', async () => {
	const app = fixture('old')
	await expect(app.list('current')).resolves.toEqual(['old'])
	app.sqlite.exec("UPDATE saved_packages SET user_id = 'destination'")
	expect(
		app.sqlite
			.prepare('SELECT COUNT(*) AS count FROM package_app_served_commits')
			.get(),
	).toMatchObject({ count: 0 })
})

test('history includes the transfer publication and clock only after commit', async () => {
	const app = fixture('old')
	app.sqlite.exec(`
		INSERT INTO org_transfer_staging
			(transfer_id, source_owner_id, target_owner_id, fingerprint, storage_ids_json, expires_at_ms, state)
		VALUES ('transfer', 'previous-owner', 'owner', 'fingerprint', '[]', 1000, 'staging');
		INSERT INTO org_transfer_artifact_publications VALUES ('source', 'old', 'transfer');
	`)
	await expect(app.listWithPublications('current')).resolves.toEqual([
		{ publishedCommit: 'old', publication: null },
	])
	app.sqlite.exec(`
		UPDATE org_transfer_staging
		SET state = 'committed', committed_at_ms = 123 WHERE transfer_id = 'transfer'
	`)
	await expect(app.listWithPublications('current')).resolves.toEqual([
		{
			publishedCommit: 'old',
			publication: { transfer_id: 'transfer', committed_at_ms: 123 },
		},
	])
})
