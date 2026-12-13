import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	buildArtifactsGitAuth: vi.fn(() => ({ username: 'x', password: 'token' })),
	buildAuthenticatedArtifactsRemote: vi.fn(
		() => 'https://x:token@artifacts.example/repo.git',
	),
	hasArtifactsAccess: vi.fn(() => true),
	isSnapshotOnlyArtifactsRemote: vi.fn(() => false),
	listArtifactServerRefs: vi.fn(),
	resolveArtifactSourceRepo: vi.fn(),
	resolveExistingArtifactSourceRepo: vi.fn(),
	runArtifactsGitWithRetry: vi.fn(async (operation: () => Promise<unknown>) =>
		operation(),
	),
	wrapArtifactsGitHttpError: vi.fn((input: { error: unknown }) => input.error),
	getEntitySourceById: vi.fn(),
	loadIsomorphicGit: vi.fn(),
	createEphemeralGitWorkspace: vi.fn(),
	git: {
		init: vi.fn(),
		addRemote: vi.fn(),
		fetch: vi.fn(),
		branch: vi.fn(),
		checkout: vi.fn(),
		listFiles: vi.fn(),
		remove: vi.fn(),
		add: vi.fn(),
		statusMatrix: vi.fn(),
		readCommit: vi.fn(),
		readBlob: vi.fn(),
		writeRef: vi.fn(),
		commit: vi.fn(),
		push: vi.fn(),
		isDescendent: vi.fn(),
	},
	filesystem: {
		rm: vi.fn(),
		lstat: vi.fn(),
		mkdir: vi.fn(),
		writeFileBytes: vi.fn(),
	},
}))

vi.mock('./artifacts.ts', () => ({
	buildArtifactsGitAuth: mocks.buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote: mocks.buildAuthenticatedArtifactsRemote,
	hasArtifactsAccess: mocks.hasArtifactsAccess,
	isSnapshotOnlyArtifactsRemote: mocks.isSnapshotOnlyArtifactsRemote,
	listArtifactServerRefs: mocks.listArtifactServerRefs,
	resolveArtifactSourceRepo: mocks.resolveArtifactSourceRepo,
	resolveExistingArtifactSourceRepo: mocks.resolveExistingArtifactSourceRepo,
}))
vi.mock('./artifacts-git-retry.ts', () => ({
	runArtifactsGitWithRetry: mocks.runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError: mocks.wrapArtifactsGitHttpError,
}))
vi.mock('./ephemeral-git-workspace.ts', () => ({
	createEphemeralGitWorkspace: mocks.createEphemeralGitWorkspace,
}))
vi.mock('./entity-sources.ts', () => ({
	getEntitySourceById: mocks.getEntitySourceById,
}))
vi.mock('./isomorphic-git-lazy.ts', () => ({
	loadIsomorphicGit: mocks.loadIsomorphicGit,
}))

const {
	deleteStagedPackageTransferRef,
	fastForwardPackageCodemodBranch,
	reconcileStagedPackageTransferBranch,
	stagePackagePreviewCommit,
	stagePackageTransferCommit,
	writeIndependentPackageDraft,
	writePackageCodemodBranch,
} = await import('./published-source-sync.ts')

const userId = ownerIdFromStored('owner-1')
const env = {
	APP_DB: { prepare: vi.fn() },
	BUNDLE_ARTIFACTS_KV: {},
} as unknown as Env

test('deleting a staged ref does not recreate a missing repository', async () => {
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValueOnce(null)
	await deleteStagedPackageTransferRef({
		env,
		repoId: 'repo',
		ref: 'refs/kody/staged/fixture',
		commit: 'commit',
	})
	expect(mocks.resolveExistingArtifactSourceRepo).toHaveBeenCalledWith(
		env,
		'repo',
	)
	expect(mocks.resolveArtifactSourceRepo).not.toHaveBeenCalled()
})

beforeEach(() => {
	vi.clearAllMocks()
	mocks.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: userId,
		entity_kind: 'package',
		repo_id: 'repo-1',
		published_commit: 'commit-published',
	})
	mocks.resolveArtifactSourceRepo.mockResolvedValue({
		info: vi.fn().mockResolvedValue({
			remote: 'https://artifacts.example/repo.git',
			defaultBranch: 'main',
		}),
		createToken: vi.fn().mockResolvedValue({ plaintext: 'token' }),
	})
	mocks.loadIsomorphicGit.mockResolvedValue({
		git: mocks.git,
		http: {},
	})
	mocks.createEphemeralGitWorkspace.mockReturnValue({
		fs: {},
		dir: '/workspace',
		filesystem: mocks.filesystem,
	})
	mocks.git.listFiles.mockResolvedValue(['index.ts'])
	mocks.git.statusMatrix.mockResolvedValue([['index.ts', 1, 2, 2]])
	mocks.git.commit.mockResolvedValue('commit-codemod')
	mocks.git.push.mockResolvedValue(undefined)
	mocks.git.isDescendent.mockResolvedValue(true)
	mocks.listArtifactServerRefs.mockResolvedValue([])
	mocks.filesystem.lstat.mockResolvedValue(null)
})

test('stages the original commit when it is a fast-forward and matches the reviewed files', async () => {
	const branch = 'kody/preview/id/digest'
	mocks.listArtifactServerRefs
		.mockResolvedValueOnce([{ ref: 'refs/heads/reviewed', oid: 'reviewed' }])
		.mockResolvedValueOnce([{ ref: `refs/heads/${branch}`, oid: 'reviewed' }])
	mocks.git.readBlob.mockResolvedValue({
		blob: new TextEncoder().encode('reviewed'),
	})
	expect(
		await stagePackagePreviewCommit({
			env,
			repoId: 'repo',
			branch,
			sourceRoot: '/',
			baseCommit: 'base',
			sourceCommit: 'reviewed',
			files: { 'index.ts': 'reviewed' },
		}),
	).toBe('reviewed')
	expect(mocks.git.commit).not.toHaveBeenCalled()
	expect(mocks.git.isDescendent).toHaveBeenCalledWith(
		expect.objectContaining({ oid: 'reviewed', ancestor: 'base' }),
	)
	expect(mocks.git.push).toHaveBeenCalledWith(
		expect.objectContaining({ remoteRef: `refs/heads/${branch}` }),
	)
})

test('stages the reviewed working-tree bytes without replacing files outside the package root', async () => {
	const branch = 'kody/preview/id/digest'
	mocks.git.listFiles.mockResolvedValue(['LICENSE', 'pkg/index.ts'])
	mocks.git.readBlob.mockImplementation(async ({ oid }) => ({
		blob: new TextEncoder().encode(
			oid === 'commit-codemod' ? 'reviewed' : 'old',
		),
	}))
	mocks.git.readCommit.mockResolvedValue({
		commit: { committer: { timestamp: 1 } },
	})
	mocks.listArtifactServerRefs.mockResolvedValueOnce([
		{ ref: `refs/heads/${branch}`, oid: 'commit-codemod' },
	])
	expect(
		await stagePackagePreviewCommit({
			env,
			repoId: 'repo',
			branch,
			sourceRoot: '/pkg',
			baseCommit: 'base',
			sourceCommit: 'base',
			files: { 'index.ts': 'reviewed' },
		}),
	).toBe('commit-codemod')
	expect(mocks.filesystem.writeFileBytes).toHaveBeenCalledExactlyOnceWith(
		'/workspace/pkg/index.ts',
		new TextEncoder().encode('reviewed'),
	)
	expect(mocks.git.remove).not.toHaveBeenCalled()
})

test('does not apply a stale checkout snapshot over newer main files', async () => {
	mocks.listArtifactServerRefs.mockResolvedValue([
		{ ref: 'refs/heads/old', oid: 'old' },
	])
	mocks.git.isDescendent.mockResolvedValue(false)
	expect(
		await stagePackagePreviewCommit({
			env,
			repoId: 'repo',
			branch: 'kody/preview/id/digest',
			sourceRoot: '/',
			baseCommit: 'new-main',
			sourceCommit: 'old',
			files: { 'index.ts': 'old snapshot' },
		}),
	).toBeNull()
	expect(mocks.filesystem.writeFileBytes).not.toHaveBeenCalled()
	expect(mocks.git.push).not.toHaveBeenCalled()
})

test('commits working-tree edits on top of the pushed preview branch that contains main', async () => {
	const branch = 'kody/preview/id/digest'
	mocks.listArtifactServerRefs
		.mockResolvedValueOnce([{ ref: 'refs/heads/ahead', oid: 'ahead' }])
		.mockResolvedValueOnce([
			{ ref: `refs/heads/${branch}`, oid: 'commit-codemod' },
		])
	mocks.git.listFiles.mockResolvedValue(['branch-only.txt', 'pkg/index.ts'])
	mocks.git.readBlob.mockImplementation(async ({ oid }) => ({
		blob: new TextEncoder().encode(
			oid === 'commit-codemod' ? 'edited' : 'committed',
		),
	}))
	mocks.git.readCommit.mockResolvedValue({
		commit: { committer: { timestamp: 1 } },
	})
	expect(
		await stagePackagePreviewCommit({
			env,
			repoId: 'repo',
			branch,
			sourceRoot: '/pkg',
			baseCommit: 'base',
			sourceCommit: 'ahead',
			files: { 'index.ts': 'edited' },
		}),
	).toBe('commit-codemod')
	expect(mocks.git.isDescendent).toHaveBeenCalledWith(
		expect.objectContaining({ oid: 'ahead', ancestor: 'base' }),
	)
	expect(mocks.git.branch).toHaveBeenLastCalledWith(
		expect.objectContaining({
			object: 'ahead',
			ref: 'codemod-source-checkout',
		}),
	)
	expect(mocks.git.checkout).toHaveBeenCalledTimes(2)
	expect(mocks.git.readCommit).toHaveBeenCalledWith(
		expect.objectContaining({ oid: 'ahead' }),
	)
	expect(mocks.filesystem.writeFileBytes).toHaveBeenCalledExactlyOnceWith(
		'/workspace/pkg/index.ts',
		new TextEncoder().encode('edited'),
	)
	expect(mocks.git.remove).not.toHaveBeenCalled()
})

test('writes an independent root commit from the pinned revision without publishing', async () => {
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValueOnce({
		info: vi
			.fn()
			.mockResolvedValue({ remote: 'https://artifacts.example/source.git' }),
		createToken: vi.fn().mockResolvedValue({ plaintext: 'read-token' }),
	})
	mocks.listArtifactServerRefs.mockResolvedValueOnce([
		{ ref: 'refs/heads/main', oid: 'commit-codemod' },
	])
	const manifest = '{"name":"@destination/example"}'
	await writeIndependentPackageDraft({
		env,
		sourceRepoId: 'source-repo',
		publishedCommit: 'reviewed-commit',
		targetRepoId: 'target-repo',
		manifestPath: 'package.json',
		manifest,
		files: { 'package.json': manifest },
	})
	expect(mocks.git.fetch).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'reviewed-commit' }),
	)
	expect(mocks.git.add).toHaveBeenCalledWith(
		expect.objectContaining({ filepath: 'package.json' }),
	)
	expect(mocks.git.commit).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'refs/heads/main', parent: [] }),
	)
	expect(mocks.resolveArtifactSourceRepo).toHaveBeenCalledWith(
		env,
		'target-repo',
	)
	expect(mocks.git.push).toHaveBeenCalledWith(
		expect.objectContaining({ remoteRef: 'refs/heads/main' }),
	)
})

test('writes a Kody branch commit parented by published_commit without updating main', async () => {
	const commit = await writePackageCodemodBranch({
		env,
		userId,
		sourceId: 'source-1',
		files: { 'index.ts': 'export const migrated = true\n' },
		editPaths: ['index.ts'],
		expectedPublishedCommit: 'commit-published',
		branch: 'kody/codemod-0019',
		commitMessage: 'codemod(0019): migrate package\n\nKody-Migration: 0019',
	})

	expect(commit).toBe('commit-codemod')
	expect(mocks.git.fetch).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'commit-published' }),
	)
	expect(mocks.git.branch).toHaveBeenNthCalledWith(
		1,
		expect.objectContaining({
			ref: 'codemod-source-checkout',
			object: 'commit-published',
		}),
	)
	expect(mocks.git.checkout).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'codemod-source-checkout' }),
	)
	expect(mocks.git.commit).toHaveBeenCalledWith(
		expect.objectContaining({
			message: expect.stringContaining('Kody-Migration: 0019'),
		}),
	)
	expect(mocks.git.branch).toHaveBeenNthCalledWith(
		2,
		expect.objectContaining({
			ref: 'kody/codemod-0019',
			object: 'commit-codemod',
			force: true,
		}),
	)
	expect(mocks.git.push).toHaveBeenNthCalledWith(
		1,
		expect.objectContaining({
			ref: 'kody/codemod-0019',
			remoteRef: 'refs/heads/kody/codemod-0019',
			force: true,
		}),
	)
	expect(mocks.git.push).toHaveBeenCalledTimes(1)
	expect(
		mocks.git.push.mock.calls.some(
			([input]) =>
				input.ref === 'main' || input.remoteRef === 'refs/heads/main',
		),
	).toBe(false)
})

test('rejects branch names outside Kody migration namespaces', async () => {
	await expect(
		writePackageCodemodBranch({
			env,
			userId,
			sourceId: 'source-1',
			files: {},
			editPaths: [],
			expectedPublishedCommit: 'commit-published',
			branch: 'main',
			commitMessage: 'codemod(0019): migrate package',
		}),
	).rejects.toThrow(
		'Package codemod branches must use a Kody migration prefix.',
	)
	expect(mocks.git.push).not.toHaveBeenCalled()
})

test('codemod branch is fast-forwarded only when the default branch still matches', async () => {
	mocks.listArtifactServerRefs
		.mockResolvedValueOnce([
			{ ref: 'refs/heads/main', oid: 'commit-published' },
			{ ref: 'refs/heads/kody/codemod-0019', oid: 'commit-codemod' },
		])
		.mockResolvedValueOnce([{ ref: 'refs/heads/main', oid: 'commit-codemod' }])

	await expect(
		fastForwardPackageCodemodBranch({
			env,
			userId,
			sourceId: 'source-1',
			branch: 'kody/codemod-0019',
			commit: 'commit-codemod',
			expectedDefaultBranchCommit: 'commit-published',
		}),
	).resolves.toBe('fast_forwarded')

	expect(mocks.git.isDescendent).toHaveBeenCalledWith(
		expect.objectContaining({
			oid: 'commit-codemod',
			ancestor: 'commit-published',
		}),
	)
	const pushInput = mocks.git.push.mock.calls[0]?.[0] as
		| {
				ref: string
				remoteRef: string
				force?: boolean
				onPrePush(input: { remoteRef: { oid: string } }): boolean
		  }
		| undefined
	expect(pushInput).toMatchObject({
		ref: 'kody/codemod-0019',
		remoteRef: 'refs/heads/main',
	})
	expect(pushInput?.force).toBeUndefined()
	expect(pushInput?.onPrePush({ remoteRef: { oid: 'commit-published' } })).toBe(
		true,
	)
})

test('does not push a codemod branch after the default branch has moved', async () => {
	mocks.listArtifactServerRefs.mockResolvedValueOnce([
		{ ref: 'refs/heads/main', oid: 'commit-other' },
		{ ref: 'refs/heads/kody/codemod-0019', oid: 'commit-codemod' },
	])

	await expect(
		fastForwardPackageCodemodBranch({
			env,
			userId,
			sourceId: 'source-1',
			branch: 'kody/codemod-0019',
			commit: 'commit-codemod',
			expectedDefaultBranchCommit: 'commit-published',
		}),
	).resolves.toBe('main_moved')
	expect(mocks.git.push).not.toHaveBeenCalled()
})

const contentHash = 'a'.repeat(64)
const stagedRef = `refs/kody/staged/${contentHash}`
const transferCommit = 'commit-renamed'

test('stages an immutable ref without writing the published branch', async () => {
	mocks.git.readCommit.mockResolvedValueOnce({
		commit: { committer: { timestamp: 1234 } },
	})
	mocks.git.commit.mockResolvedValueOnce(transferCommit)
	mocks.listArtifactServerRefs
		.mockResolvedValueOnce([
			{ ref: 'refs/heads/main', oid: 'commit-published' },
		])
		.mockResolvedValueOnce([{ ref: stagedRef, oid: transferCommit }])

	await expect(
		stagePackageTransferCommit({
			env,
			repoId: 'repo-1',
			publishedCommit: 'commit-published',
			contentHash,
			files: { 'index.ts': 'export const renamed = true\n' },
			editPaths: ['index.ts'],
		}),
	).resolves.toEqual({ ref: stagedRef, commit: transferCommit, branch: 'main' })

	expect(mocks.git.push).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ ref: stagedRef, remoteRef: stagedRef }),
	)
	const { onPrePush } = mocks.git.push.mock.calls[0]![0]
	expect(onPrePush({ remoteRef: { oid: '0'.repeat(40) } })).toBe(true)
	expect(onPrePush({ remoteRef: { oid: transferCommit } })).toBe(true)
	expect(onPrePush({ remoteRef: { oid: 'different-release' } })).toBe(false)
})

test('binds verified credential needs to the staged commit even without a tree change', async () => {
	mocks.git.statusMatrix.mockResolvedValueOnce([])
	mocks.git.readCommit.mockResolvedValueOnce({
		commit: { committer: { timestamp: 1234 } },
	})
	mocks.git.commit.mockResolvedValueOnce(transferCommit)
	mocks.listArtifactServerRefs
		.mockResolvedValueOnce([
			{ ref: 'refs/heads/main', oid: 'commit-published' },
		])
		.mockResolvedValueOnce([{ ref: stagedRef, oid: transferCommit }])
	const credentialNeedsDigest = 'b'.repeat(64)
	await expect(
		stagePackageTransferCommit({
			env,
			repoId: 'repo-1',
			publishedCommit: 'commit-published',
			contentHash,
			credentialNeedsDigest,
			files: {},
			editPaths: [],
		}),
	).resolves.toMatchObject({ commit: transferCommit })
	expect(mocks.git.commit).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			message: `Rename package for organization transfer\n\nKody-Credential-Needs: ${credentialNeedsDigest}`,
			author: expect.objectContaining({ timestamp: 1234 }),
			committer: expect.objectContaining({ timestamp: 1234 }),
		}),
	)
})

test('reconciles the staged ref to main once and accepts an idempotent replay', async () => {
	mocks.listArtifactServerRefs
		.mockResolvedValueOnce([
			{ ref: 'refs/heads/main', oid: 'commit-published' },
			{ ref: stagedRef, oid: transferCommit },
		])
		.mockResolvedValue([{ ref: 'refs/heads/main', oid: transferCommit }])
	const input = {
		env,
		repoId: 'repo-1',
		ref: stagedRef,
		branch: 'main',
		commit: transferCommit,
		expectedDefaultBranchCommit: 'commit-published',
	}
	await expect(reconcileStagedPackageTransferBranch(input)).resolves.toBe(
		'fast_forwarded',
	)
	await expect(reconcileStagedPackageTransferBranch(input)).resolves.toBe(
		'fast_forwarded',
	)
	expect(mocks.git.push).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ ref: stagedRef, remoteRef: 'refs/heads/main' }),
	)
})
