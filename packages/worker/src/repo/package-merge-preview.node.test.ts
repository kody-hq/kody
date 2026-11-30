import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	buildArtifactsGitAuth: vi.fn(() => ({ username: 'x', password: 'token' })),
	buildAuthenticatedArtifactsRemote: vi.fn(() => 'https://x:token@repo.git'),
	resolveArtifactSourceRepo: vi.fn(),
	createEphemeralGitWorkspace: vi.fn(),
	loadIsomorphicGit: vi.fn(),
	createPackageMergeCandidate: vi.fn(),
	isRepoSessionRebaseStoppedMessage: vi.fn(
		(message: string) => message === 'merge conflict',
	),
	git: {
		clone: vi.fn(),
		fetch: vi.fn(),
		listFiles: vi.fn(),
		readBlob: vi.fn(),
	},
}))

vi.mock('./artifacts.ts', () => ({
	buildArtifactsGitAuth: (...args: Array<unknown>) =>
		mocks.buildArtifactsGitAuth(...args),
	buildAuthenticatedArtifactsRemote: (...args: Array<unknown>) =>
		mocks.buildAuthenticatedArtifactsRemote(...args),
	resolveArtifactSourceRepo: (...args: Array<unknown>) =>
		mocks.resolveArtifactSourceRepo(...args),
}))
vi.mock('./ephemeral-git-workspace.ts', () => ({
	createEphemeralGitWorkspace: (...args: Array<unknown>) =>
		mocks.createEphemeralGitWorkspace(...args),
}))
vi.mock('#worker/isomorphic-git-load.ts', () => ({
	loadIsomorphicGit: (...args: Array<unknown>) =>
		mocks.loadIsomorphicGit(...args),
}))
vi.mock('./package-merge-git.ts', () => ({
	createPackageMergeCandidate: (...args: Array<unknown>) =>
		mocks.createPackageMergeCandidate(...args),
}))
vi.mock('./repo-session-caller-error.ts', () => ({
	isRepoSessionRebaseStoppedMessage: (...args: Array<unknown>) =>
		mocks.isRepoSessionRebaseStoppedMessage(...args),
}))

const { readPackageMergeCandidateTree } =
	await import('./package-merge-preview.ts')

beforeEach(() => {
	vi.clearAllMocks()
	mocks.resolveArtifactSourceRepo.mockResolvedValue({
		info: vi.fn().mockResolvedValue({
			remote: 'https://repo.git',
			defaultBranch: 'main',
		}),
		createToken: vi.fn().mockResolvedValue({ plaintext: 'read-token' }),
	})
	mocks.createEphemeralGitWorkspace.mockReturnValue({
		fs: {},
		dir: '/workspace',
	})
	mocks.loadIsomorphicGit.mockResolvedValue({ git: mocks.git, http: {} })
	mocks.git.clone.mockResolvedValue(undefined)
	mocks.git.fetch.mockResolvedValue(undefined)
	mocks.git.listFiles.mockResolvedValue(['index.ts'])
	mocks.git.readBlob.mockResolvedValue({
		blob: new TextEncoder().encode('export const merged = true\n'),
	})
	mocks.createPackageMergeCandidate.mockResolvedValue({
		branch: 'kody/merge/request-1',
		commit: 'commit-merge',
	})
})

test('reads the tree from a local merge candidate without publishing it', async () => {
	const tree = await readPackageMergeCandidateTree({
		env: {} as Env,
		repoId: 'repo-1',
		defaultBranch: 'main',
		baseCommit: 'commit-base',
		branch: 'agent/change',
		headCommit: 'commit-head',
		requestId: 'request-1',
		title: 'Update package',
	})

	expect(tree).toEqual({ 'index.ts': 'export const merged = true\n' })
	expect(mocks.git.clone).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'main', noCheckout: true }),
	)
	expect(mocks.git.fetch).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'agent/change' }),
	)
	expect(mocks.createPackageMergeCandidate).toHaveBeenCalledWith(
		expect.objectContaining({
			baseCommit: 'commit-base',
			headCommit: 'commit-head',
			requestId: 'request-1',
		}),
	)
})

test('returns no tree when the candidate merge conflicts', async () => {
	mocks.createPackageMergeCandidate.mockRejectedValue(
		new Error('merge conflict'),
	)

	await expect(
		readPackageMergeCandidateTree({
			env: {} as Env,
			repoId: 'repo-1',
			defaultBranch: 'main',
			baseCommit: 'commit-base',
			branch: 'agent/change',
			headCommit: 'commit-head',
			requestId: 'request-1',
			title: 'Update package',
		}),
	).resolves.toBeNull()
	expect(mocks.git.listFiles).not.toHaveBeenCalled()
})
