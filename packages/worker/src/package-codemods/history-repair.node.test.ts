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
vi.mock('#worker/repo/published-source-sync.ts', () => ({
	writePackageHistoryRepairBranch: mocks.writePackageHistoryRepairBranch,
	fastForwardPackageCodemodBranch: mocks.fastForwardPackageCodemodBranch,
}))
vi.mock('./engine.ts', () => ({
	publishCodemodBranchCommit: mocks.publishCodemodBranchCommit,
}))
vi.mock('#worker/package-capabilities/package-merge-requests.ts', () => ({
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
			optedOut?: boolean
			lockedAt?: string | null
			listedAt?: string | null
			codemodAt?: string
		} = {},
	) {
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, kody_id, name, description, source_id, is_private, locked_at, codemods_opted_out_at, created_at, updated_at)
				 VALUES (?, 'org-a', ?, ?, '', ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				id,
				`@a/${id}`,
				`source-${id}`,
				options.isPrivate ? 1 : 0,
				options.lockedAt ?? null,
				options.optedOut ? listedAt : null,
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
	const step = (
		apply: boolean,
		page: {
			cursor?: string | null
			limit?: number
			packageIds?: Array<string> | null
		} = {},
	) =>
		runPackageHistoryRepairStep({
			env,
			baseUrl: 'https://kody.test',
			initiatedByUserId: 'admin',
			apply,
			cursor: page.cursor ?? null,
			limit: page.limit ?? 10,
			packageIds: page.packageIds ?? null,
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
	pkg('opted-out', { optedOut: true })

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

test('stopping a history repair records the landed item and skips the next repair', async () => {
	const { sqlite, pkg, step } = setup()
	pkg('open')
	pkg('second')
	mocks.publishCodemodBranchCommit.mockImplementationOnce(
		async ({ commit }) => {
			sqlite.exec(
				"UPDATE package_codemod_runs SET status = 'abandoned' WHERE codemod_id = 'history-repair'",
			)
			return { status: 'published', published_commit: commit }
		},
	)
	await expect(step(true)).rejects.toThrow('changed during this step')
	expect(mocks.writePackageHistoryRepairBranch).toHaveBeenCalledTimes(1)
	expect(mocks.publishCodemodBranchCommit).toHaveBeenCalledTimes(1)
	expect(
		sqlite
			.prepare(`SELECT r.status, i.status AS item_status, i.package_id
		FROM package_codemod_runs r JOIN package_codemod_run_items i ON i.run_id = r.id
		WHERE r.codemod_id = 'history-repair'`)
			.all(),
	).toEqual([
		{ status: 'abandoned', item_status: 'applied', package_id: 'open' },
	])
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

test('a package whose owner rejected a repair merge request is not proposed again', async () => {
	const { sqlite, pkg, step } = setup()
	pkg('declined', { lockedAt: listedAt })
	sqlite
		.prepare(
			`INSERT INTO package_codemod_runs (id, codemod_id, mode, initiated_by_user_id, status, created_at, updated_at)
			 VALUES ('run-repair', 'history-repair', 'apply', 'admin', 'completed', ?, ?)`,
		)
		.run(afterFix, afterFix)
	sqlite
		.prepare(
			`INSERT INTO package_codemod_run_items (id, run_id, user_id, package_id, kody_id, status, before_commit, proposed_commit, created_at, updated_at)
			 VALUES ('item-declined-repair', 'run-repair', 'org-a', 'declined', 'declined', 'declined', 'pin-declined', 'repair-pin-declined', ?, ?)`,
		)
		.run(afterFix, afterFix)

	const result = await step(true)

	expect(result.items).toEqual([])
	expect(mocks.openKodyPackageMergeRequest).not.toHaveBeenCalled()
})

test('a pre-fix codemod reverted after the fix still maps its cut root', async () => {
	const { sqlite, pkg, step } = setup()
	pkg('reverted')
	sqlite
		.prepare(
			`UPDATE package_codemod_run_items SET status = 'reverted', after_commit = 'revert-reverted' WHERE id = 'item-reverted'`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO package_codemod_runs (id, codemod_id, mode, initiated_by_user_id, status, created_at, updated_at)
			 VALUES ('run-revert', '0018-declare-package-app-capabilities', 'revert', 'admin', 'completed', ?, ?)`,
		)
		.run(afterFix, afterFix)
	sqlite
		.prepare(
			`INSERT INTO package_codemod_run_items (id, run_id, user_id, package_id, kody_id, status, before_commit, after_commit, created_at, updated_at)
			 VALUES ('item-revert', 'run-revert', 'org-a', 'reverted', 'reverted', 'reverted', 'root-reverted', 'revert-reverted', ?, ?)`,
		)
		.run(afterFix, afterFix)

	await step(false)

	expect(mocks.writePackageHistoryRepairBranch).toHaveBeenCalledWith(
		expect.objectContaining({
			cuts: new Map([
				['revert-reverted', 'served-reverted'],
				['root-reverted', 'served-reverted'],
			]),
		}),
	)
})

test('continuing a canary with the cursor keeps its package filter', async () => {
	const { pkg, step } = setup()
	pkg('canary-a')
	pkg('canary-b')
	pkg('outside')

	const first = await step(false, {
		limit: 1,
		packageIds: ['canary-a', 'canary-b'],
	})
	expect(first.items.map((item) => item.packageId)).toEqual(['canary-a'])
	expect(first.nextCursor).not.toBeNull()

	const second = await step(false, { limit: 1, cursor: first.nextCursor })

	expect(second.items.map((item) => item.packageId)).toEqual(['canary-b'])
	expect(second.nextCursor).toBeNull()

	const fleet = await step(false, { limit: 1 })
	await expect(
		step(true, { cursor: fleet.nextCursor, packageIds: ['canary-a'] }),
	).rejects.toThrow(
		'packageIds must match the filter the cursor was issued for.',
	)
})
