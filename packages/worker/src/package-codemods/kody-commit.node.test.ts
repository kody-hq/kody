import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { buildPackageCodemodKodyCommitReport } from '#mcp/capabilities/admin/admin-package-codemod-kody-commit-report.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	describeKodyAuthoredCommit,
	getKodyAuthoredPublishedCommit,
} from './kody-commit.ts'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

const beforeFix = '2026-10-16T00:00:00.000Z'
const afterFix = '2026-11-20T00:00:00.000Z'

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const pkg = (id: string, publishedCommit: string) => {
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, kody_id, name, description, source_id, created_at, updated_at)
				 VALUES (?, 'org-a', ?, ?, '', ?, ?, ?)`,
			)
			.run(id, id, `@a/${id}`, `source-${id}`, beforeFix, beforeFix)
		sqlite
			.prepare(
				`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
				 VALUES (?, 'org-a', 'package', ?, ?, ?, ?, ?)`,
			)
			.run(
				`source-${id}`,
				id,
				`repo-${id}`,
				publishedCommit,
				beforeFix,
				beforeFix,
			)
	}
	const run = (id: string, codemodId: string) => {
		sqlite
			.prepare(
				`INSERT INTO package_codemod_runs (id, codemod_id, mode, initiated_by_user_id, status, created_at, updated_at)
				 VALUES (?, ?, 'apply', 'admin', 'completed', ?, ?)`,
			)
			.run(id, codemodId, beforeFix, beforeFix)
	}
	const item = (
		runId: string,
		packageId: string,
		status: string,
		afterCommit: string | null,
		at: string,
		updatedAt = at,
	) => {
		sqlite
			.prepare(
				`INSERT INTO package_codemod_run_items (id, run_id, user_id, package_id, kody_id, status, before_commit, after_commit, created_at, updated_at)
				 VALUES (?, ?, 'org-a', ?, ?, ?, 'commit-owner', ?, ?, ?)`,
			)
			.run(
				`${runId}-${packageId}`,
				runId,
				packageId,
				packageId,
				status,
				afterCommit,
				at,
				updatedAt,
			)
	}
	return { db: createD1FromSqlite(sqlite), pkg, run, item }
}

test('names the published commit a codemod wrote, and not an owner commit', async () => {
	const { db, pkg, run, item } = setup()
	pkg('pkg-kody', 'commit-kody')
	pkg('pkg-owner', 'commit-owner-later')
	run('run-14', '0014-seal-credential-stamps')
	item('run-14', 'pkg-kody', 'applied', 'commit-kody', beforeFix)
	item('run-14', 'pkg-owner', 'applied', 'commit-kody-old', beforeFix)

	const kodyCommit = await getKodyAuthoredPublishedCommit(db, {
		userId: 'org-a' as never,
		packageId: 'pkg-kody',
		publishedCommit: 'commit-kody',
	})
	expect(kodyCommit).toEqual({
		commit: 'commit-kody',
		codemod_id: '0014-seal-credential-stamps',
		written_at: beforeFix,
	})
	expect(describeKodyAuthoredCommit(kodyCommit!)).toContain(
		'git merge --allow-unrelated-histories commit-kody',
	)
	await expect(
		getKodyAuthoredPublishedCommit(db, {
			userId: 'org-a' as never,
			packageId: 'pkg-owner',
			publishedCommit: 'commit-owner-later',
		}),
	).resolves.toBeNull()
})

test('counts packages codemods wrote to before and after the parent fix', async () => {
	const { db, pkg, run, item } = setup()
	pkg('pkg-a', 'commit-a')
	pkg('pkg-b', 'commit-b-owner')
	pkg('pkg-c', 'commit-c')
	pkg('pkg-d', 'commit-d')
	pkg('pkg-e', 'commit-e-owner')
	run('run-13', '0013-other')
	run('run-14', '0014-seal-credential-stamps')
	item('run-13', 'pkg-a', 'applied', 'commit-a-13', beforeFix)
	item('run-14', 'pkg-a', 'applied', 'commit-a', beforeFix)
	item('run-14', 'pkg-b', 'applied', 'commit-b', beforeFix)
	item('run-14', 'pkg-c', 'applied', 'commit-c', afterFix)
	item('run-14', 'pkg-d', 'failed', null, beforeFix)
	item('run-14', 'pkg-e', 'reverted', 'commit-e', beforeFix, afterFix)

	await expect(buildPackageCodemodKodyCommitReport(db)).resolves.toEqual({
		parentFixAt: '2026-11-16T16:10:56.000Z',
		byCodemod: [
			{
				codemodId: '0013-other',
				packages: 1,
				packagesBeforeParentFix: 1,
				packagesStillServingKodyCommit: 0,
			},
			{
				codemodId: '0014-seal-credential-stamps',
				packages: 4,
				packagesBeforeParentFix: 3,
				packagesStillServingKodyCommit: 2,
			},
		],
		packagesBeforeParentFix: 3,
	})
})
