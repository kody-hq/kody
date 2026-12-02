import {
	cleanFiles,
	createEnv,
	getBranchFixtureCodemod,
	getMocks,
	loadedSource,
	savedPackage,
	setupMocks,
	step,
} from './engine.node-test-support.ts'
import { expect, test } from 'vitest'

const branchFixtureCodemod = getBranchFixtureCodemod()
const mocks = getMocks()

test('published-only codemod transforms use the protected branch lane', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-branch-migration')
	mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
	mocks.loadPackageSourceBySourceId.mockResolvedValue(
		loadedSource({
			files: cleanFiles(),
			publishedCommit: 'commit-published-old',
			repoId: 'repo-branch-migration',
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		}),
	)
	mocks.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-head-moved',
	})

	const applied = await step(env, {
		mode: 'apply',
		codemodId: branchFixtureCodemod.id,
	})

	expect(applied.items[0]).toMatchObject({
		status: 'applied',
		afterCommit: 'commit-after',
	})
	expect(mocks.writePackageCodemodBranch).toHaveBeenCalledWith(
		expect.objectContaining({
			expectedPublishedCommit: 'commit-published-old',
		}),
	)
	expect(mocks.publishFromExternalRef).toHaveBeenCalledOnce()
	expect(mocks.fastForwardPackageCodemodBranch).not.toHaveBeenCalled()
	expect(mocks.openKodyPackageMergeRequest).toHaveBeenCalledOnce()
	expect(mocks.syncArtifactSourceSnapshot).not.toHaveBeenCalled()
})

test.each(['aligned', 'drifted'] as const)(
	'protected published-only codemods use a merge request when %s',
	async (alignment) => {
		setupMocks()
		const { env } = createEnv()
		const pkg = {
			...savedPackage(`pkg-locked-${alignment}`),
			lockedAt: '2026-10-12T00:00:00.000Z',
		}
		const publishedCommit = `commit-${alignment}`
		mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
		mocks.loadPackageSourceBySourceId.mockResolvedValue(
			loadedSource({
				files: cleanFiles(),
				publishedCommit,
				repoId: `repo-locked-${alignment}`,
				sourceId: pkg.sourceId,
				userId: pkg.userId,
			}),
		)
		mocks.resolveArtifactSourceHead.mockResolvedValue({
			branch: 'main',
			commit: alignment === 'aligned' ? publishedCommit : 'commit-head-moved',
		})

		const result = await step(env, {
			mode: 'apply',
			codemodId: branchFixtureCodemod.id,
		})

		expect(result.items[0]).toMatchObject({
			status: 'proposed',
			packageId: pkg.id,
		})
		expect(mocks.writePackageCodemodBranch).toHaveBeenCalledWith(
			expect.objectContaining({ expectedPublishedCommit: publishedCommit }),
		)
		expect(mocks.openKodyPackageMergeRequest).toHaveBeenCalledOnce()
		expect(mocks.publishFromExternalRef).not.toHaveBeenCalled()
		expect(mocks.fastForwardPackageCodemodBranch).not.toHaveBeenCalled()
	},
)

test('a drifted codemod revert waits for the default branch to catch up', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-drifted-revert')
	mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
	mocks.loadPackageSourceBySourceId.mockResolvedValue(
		loadedSource({
			files: cleanFiles(),
			publishedCommit: 'commit-before',
			repoId: 'repo-drifted-revert',
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		}),
	)
	mocks.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-head-moved',
	})
	const applied = await step(env, {
		mode: 'apply',
		codemodId: branchFixtureCodemod.id,
	})
	expect(applied.items[0]?.status).toBe('applied')
	mocks.loadPackageSourceBySourceId.mockResolvedValue(
		loadedSource({
			files: cleanFiles(),
			publishedCommit: 'commit-after',
			repoId: 'repo-drifted-revert',
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		}),
	)

	const reverted = await step(env, {
		mode: 'revert',
		codemodId: branchFixtureCodemod.id,
		revertOfRunId: applied.runId,
	})

	expect(reverted.items[0]?.status).toBe('skipped_drift')
	expect(mocks.writePackageCodemodBranch).toHaveBeenCalledOnce()
	expect(mocks.publishFromExternalRef).toHaveBeenCalledOnce()
})

test('an aligned published-only codemod reverts through a branch', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-aligned-revert')
	mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
	mocks.loadPackageSourceBySourceId.mockResolvedValue(
		loadedSource({
			files: cleanFiles(),
			publishedCommit: 'commit-aligned',
			repoId: 'repo-aligned-revert',
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		}),
	)
	mocks.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-aligned',
	})
	const applied = await step(env, {
		mode: 'apply',
		codemodId: branchFixtureCodemod.id,
	})
	expect(applied.items[0]?.status).toBe('applied')
	mocks.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-after',
	})
	mocks.loadPackageSourceBySourceId.mockResolvedValue(
		loadedSource({
			files: cleanFiles(),
			publishedCommit: 'commit-after',
			repoId: 'repo-aligned-revert',
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		}),
	)
	mocks.publishFromExternalRef.mockResolvedValueOnce({
		status: 'published',
		published_commit: 'commit-reverted',
	})

	const reverted = await step(env, {
		mode: 'revert',
		codemodId: branchFixtureCodemod.id,
		revertOfRunId: applied.runId,
	})

	expect(reverted.items[0]).toMatchObject({
		status: 'reverted',
		afterCommit: 'commit-reverted',
	})
	expect(mocks.writePackageCodemodBranch).toHaveBeenCalledTimes(2)
	expect(mocks.publishFromExternalRef).toHaveBeenCalledTimes(2)
	expect(mocks.openKodyPackageMergeRequest).toHaveBeenCalledOnce()
})
