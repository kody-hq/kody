import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { runPackageHistoryRepairStep } from './history-repair.ts'

const mocks = vi.hoisted(() => ({
	writePackageHistoryRepairBranch: vi.fn(),
	fastForwardPackageCodemodBranch: vi.fn(),
	publishCodemodBranchCommit: vi.fn(),
	openKodyPackageMergeRequest: vi.fn(),
	refreshSavedPackageProjection: vi.fn(),
}))

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)
vi.mock('#worker/repo/source-sync.ts', () => ({
	writePackageHistoryRepairBranch: mocks.writePackageHistoryRepairBranch,
	fastForwardPackageCodemodBranch: mocks.fastForwardPackageCodemodBranch,
}))
vi.mock('./engine.ts', () => ({
	publishCodemodBranchCommit: mocks.publishCodemodBranchCommit,
}))
vi.mock('#worker/app/package-merge-requests.ts', () => ({
	openKodyPackageMergeRequest: mocks.openKodyPackageMergeRequest,
}))
vi.mock('#worker/package-registry/service.ts', () => ({
	refreshSavedPackageProjection: mocks.refreshSavedPackageProjection,
}))

const listedAt = '2026-09-01T00:00:00.000Z'
const beforeFix = '2026-10-16T00:00:00.000Z'
const afterFix = '2026-11-20T00:00:00.000Z'

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO package_codemod_runs (id, codemod_id, mode, initiated_by_user_id, status, created_at, updated_at)
			 VALUES ('run-18', '0018-declare-package-app-capabilities', 'apply', 'admin', 'completed', ?, ?)`,
		)
		.run(beforeFix, beforeFix)
	function pkg(
		id: string,
		options: {
			isPrivate?: boolean
			lockedAt?: string | null
			listedAt?: string | null
			codemodAt?: string
		} = {},
	) {
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, kody_id, name, description, source_id, is_private, locked_at, created_at, updated_at)
				 VALUES (?, 'org-a', ?, ?, '', ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				id,
				`@a/${id}`,
				`source-${id}`,
				options.isPrivate ? 1 : 0,
				options.lockedAt ?? null,
				listedAt,
				listedAt,
			)
		sqlite
			.prepare(
				`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
				 VALUES (?, 'org-a', 'package', ?, ?, ?, ?, ?)`,
			)
			.run(`source-${id}`, id, `repo-${id}`, `pin-${id}`, listedAt, listedAt)
		if (options.listedAt !== null) {
			sqlite
				.prepare(
					`INSERT INTO community_listings (id, owner_user_id, package_id, source_id, kody_id, name, description, license, pinned_commit, created_at, updated_at, published_at)
					 VALUES (?, 'org-a', ?, ?, ?, ?, '', 'MIT', ?, ?, ?, ?)`,
				)
				.run(
					`listing-${id}`,
					id,
					`source-${id}`,
					id,
					`@a/${id}`,
					`pin-${id}`,
					options.listedAt ?? listedAt,
					options.listedAt ?? listedAt,
					options.listedAt ?? listedAt,
				)
		}
		const at = options.codemodAt ?? beforeFix
		sqlite
			.prepare(
				`INSERT INTO package_codemod_run_items (id, run_id, user_id, package_id, kody_id, status, before_commit, after_commit, created_at, updated_at)
				 VALUES (?, 'run-18', 'org-a', ?, ?, 'applied', ?, ?, ?, ?)`,
			)
			.run(`item-${id}`, id, id, `served-${id}`, `root-${id}`, at, at)
	}
	const db = createD1FromSqlite(sqlite)
	const env = { APP_DB: db } as unknown as Env
	const step = (apply: boolean) =>
		runPackageHistoryRepairStep({
			env,
			baseUrl: 'https://kody.test',
			initiatedByUserId: 'admin',
			apply,
			cursor: null,
			limit: 10,
			packageIds: null,
		})
	return { sqlite, pkg, step }
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.writePackageHistoryRepairBranch.mockImplementation(
		async (input: {
			cuts: Map<string, string>
			write: boolean
			expectedPublishedCommit: string
		}) => ({
			grafts: [...input.cuts.values()],
			commit: input.write ? `repair-${input.expectedPublishedCommit}` : null,
		}),
	)
	mocks.publishCodemodBranchCommit.mockImplementation(
		async (input: { commit: string }) => ({
			status: 'published',
			published_commit: input.commit,
		}),
	)
	mocks.fastForwardPackageCodemodBranch.mockResolvedValue('fast_forwarded')
})

test('only public packages listed before the pre-fix codemod are repair candidates', async () => {
	const { pkg, step } = setup()
	pkg('listed')
	pkg('private', { isPrivate: true })
	pkg('relisted-later', { listedAt: '2026-10-20T00:00:00.000Z' })
	pkg('never-listed', { listedAt: null })
	pkg('after-fix', { codemodAt: afterFix })

	const result = await step(false)

	expect(result.runId).toBeNull()
	expect(result.items).toEqual([
		expect.objectContaining({
			packageId: 'listed',
			status: 'would_repair',
			grafts: ['served-listed'],
			beforeCommit: 'pin-listed',
		}),
	])
	expect(mocks.writePackageHistoryRepairBranch).toHaveBeenCalledWith(
		expect.objectContaining({
			cuts: new Map([['root-listed', 'served-listed']]),
			expectedPublishedCommit: 'pin-listed',
			write: false,
		}),
	)
	expect(mocks.publishCodemodBranchCommit).not.toHaveBeenCalled()
})

test('apply publishes the repair merge through the codemod branch, and a locked package gets a merge request', async () => {
	const { sqlite, pkg, step } = setup()
	pkg('open')
	pkg('locked', { lockedAt: listedAt })

	const result = await step(true)

	expect(result.items.map((item) => [item.packageId, item.status])).toEqual([
		['locked', 'proposed'],
		['open', 'repaired'],
	])
	expect(mocks.openKodyPackageMergeRequest).toHaveBeenCalledTimes(1)
	expect(mocks.openKodyPackageMergeRequest).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId: 'locked',
			branch: 'kody/codemod-history-repair',
		}),
	)
	expect(mocks.publishCodemodBranchCommit).toHaveBeenCalledTimes(1)
	expect(mocks.publishCodemodBranchCommit).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-open',
			commit: 'repair-pin-open',
		}),
	)
	expect(mocks.fastForwardPackageCodemodBranch).toHaveBeenCalledWith(
		expect.objectContaining({ expectedDefaultBranchCommit: 'pin-open' }),
	)
	const rows = sqlite
		.prepare(
			`SELECT package_id, status, before_commit, after_commit, proposed_commit
			FROM package_codemod_run_items WHERE run_id = ? ORDER BY package_id`,
		)
		.all(result.runId)
	expect(rows).toEqual([
		{
			package_id: 'locked',
			status: 'proposed',
			before_commit: 'pin-locked',
			after_commit: null,
			proposed_commit: 'repair-pin-locked',
		},
		{
			package_id: 'open',
			status: 'applied',
			before_commit: 'pin-open',
			after_commit: 'repair-pin-open',
			proposed_commit: null,
		},
	])
})

test('a package whose history has nothing left to reconnect is clean', async () => {
	const { pkg, step } = setup()
	pkg('done')
	mocks.writePackageHistoryRepairBranch.mockResolvedValue({
		grafts: [],
		commit: null,
	})

	const result = await step(true)

	expect(result.items).toEqual([
		expect.objectContaining({ packageId: 'done', status: 'clean' }),
	])
	expect(mocks.publishCodemodBranchCommit).not.toHaveBeenCalled()
})
