import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { buildPackageAppRunsAsMigrationReport } from './admin-package-app-runs-as-migration-report.ts'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

const now = '2026-11-29T00:00:00.000Z'

test('lists live apps whose runs-as pick is not their publisher', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	sqlite.exec(
		`INSERT INTO users (id, username, email, stable_user_id, password_hash) VALUES
			(1, 'ada', 'ada@example.com', 'user-ada', 'unused'),
			(2, 'bob', 'bob@example.com', 'user-bob', 'unused');
		INSERT INTO orgs (id, slug, created_at, updated_at)
			VALUES ('org-team', 'team', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');`,
	)
	const app = (
		id: string,
		authority: { runsAs: string | null; publisher: string | null },
		hasApp = 1,
	) => {
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, kody_id, name, description, source_id, has_app, created_at, updated_at)
				 VALUES (?, 'org-team', ?, ?, '', ?, ?, ?, ?)`,
			)
			.run(id, id, `@team/${id}`, `source-${id}`, hasApp, now, now)
		sqlite
			.prepare(
				`INSERT INTO package_app_authority
				 (package_id, owner_id, runs_as_person_id, published_by_person_id, updated_at)
				 VALUES (?, 'org-team', ?, ?, ?)`,
			)
			.run(id, authority.runsAs, authority.publisher, now)
	}
	app('switched', { runsAs: 'user-ada', publisher: 'user-bob' })
	app('unknown-publisher', { runsAs: 'user-bob', publisher: null })
	app('same', { runsAs: 'user-ada', publisher: 'user-ada' })
	app('purged-publisher', { runsAs: 'user-ada', publisher: 'user-gone' })
	app('no-pick', { runsAs: null, publisher: 'user-ada' })
	app('no-app', { runsAs: 'user-ada', publisher: 'user-bob' }, 0)

	expect(
		await buildPackageAppRunsAsMigrationReport(createD1FromSqlite(sqlite)),
	).toEqual({
		switchedApps: 3,
		apps: [
			{
				org: 'team',
				package: '@team/purged-publisher',
				runsAs: 'ada',
				publisher: 'user-gone',
			},
			{
				org: 'team',
				package: '@team/switched',
				runsAs: 'ada',
				publisher: 'bob',
			},
			{
				org: 'team',
				package: '@team/unknown-publisher',
				runsAs: 'bob',
				publisher: null,
			},
		],
	})
})
