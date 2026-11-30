import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	buildArtifactsGitAuth: vi.fn(() => ({ username: 'x', password: 'token' })),
	buildAuthenticatedArtifactsRemote: vi.fn(
		() => 'https://x:token@artifacts.example/repo.git',
	),
	hasArtifactsAccess: vi.fn(() => true),
	isSnapshotOnlyArtifactsRemote: vi.fn(() => false),
	resolveArtifactSourceRepo: vi.fn(),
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
		commit: vi.fn(),
		push: vi.fn(),
	},
	filesystem: {
		rm: vi.fn(),
		mkdir: vi.fn(),
		writeFileBytes: vi.fn(),
	},
}))

vi.mock('./artifacts.ts', () => ({
	buildArtifactsGitAuth: (...args: Array<unknown>) =>
		mocks.buildArtifactsGitAuth(...args),
	buildAuthenticatedArtifactsRemote: (...args: Array<unknown>) =>
		mocks.buildAuthenticatedArtifactsRemote(...args),
	hasArtifactsAccess: (...args: Array<unknown>) =>
		mocks.hasArtifactsAccess(...args),
	isSnapshotOnlyArtifactsRemote: (...args: Array<unknown>) =>
		mocks.isSnapshotOnlyArtifactsRemote(...args),
	resolveArtifactSourceRepo: (...args: Array<unknown>) =>
		mocks.resolveArtifactSourceRepo(...args),
}))
vi.mock('./artifacts-git-retry.ts', () => ({
	runArtifactsGitWithRetry: (...args: Array<unknown>) =>
		mocks.runArtifactsGitWithRetry(...args),
	wrapArtifactsGitHttpError: (...args: Array<unknown>) =>
		mocks.wrapArtifactsGitHttpError(...args),
}))
vi.mock('./ephemeral-git-workspace.ts', () => ({
	createEphemeralGitWorkspace: (...args: Array<unknown>) =>
		mocks.createEphemeralGitWorkspace(...args),
}))
vi.mock('./entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		mocks.getEntitySourceById(...args),
}))
vi.mock('./isomorphic-git-lazy.ts', () => ({
	loadIsomorphicGit: (...args: Array<unknown>) =>
		mocks.loadIsomorphicGit(...args),
}))

const { writePackageCodemodBranch } = await import('./published-source-sync.ts')

const userId = ownerIdFromStored('owner-1')
const env = {
	APP_DB: { prepare: vi.fn() },
	BUNDLE_ARTIFACTS_KV: {},
} as unknown as Env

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
	expect(mocks.git.push).toHaveBeenNthCalledWith(
		2,
		expect.objectContaining({ ref: 'kody-published', delete: true }),
	)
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
