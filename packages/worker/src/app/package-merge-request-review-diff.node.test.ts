import { beforeEach, expect, test, vi } from 'vitest'
import { wrapArtifactsGitHttpError } from '#worker/repo/artifacts-git-retry.ts'

const mockModule = vi.hoisted(() => ({
	readArtifactTreeAtCommit: vi.fn(),
	readPackageMergeCandidateTree: vi.fn(),
}))

vi.mock('#worker/repo/artifact-file.ts', () => ({
	readArtifactTreeAtCommit: mockModule.readArtifactTreeAtCommit,
}))
vi.mock('#worker/repo/package-merge-preview.ts', () => ({
	readPackageMergeCandidateTree: mockModule.readPackageMergeCandidateTree,
}))

const { loadPackageMergeRequestReviewDiff } =
	await import('./package-merge-request-review-diff.ts')

const baseInput = {
	env: {} as Env,
	repoId: 'repo-1',
	status: 'merged' as const,
	baseCommit: 'base-1',
	headCommit: 'head-1',
	mergedCommit: 'merge-1',
	publishedCommit: 'published-1',
	currentBaseCommit: 'main-2',
	branch: 'feature/a',
	requestId: 'mr-1',
	title: 'Change',
}

beforeEach(() => {
	vi.clearAllMocks()
	mockModule.readArtifactTreeAtCommit.mockImplementation(
		async ({ commit }: { commit: string }) =>
			commit === 'base-1' ? { 'index.ts': 'before' } : { 'index.ts': 'after' },
	)
})

test('resolved requests diff their stored base and merge commit OIDs', async () => {
	const result = await loadPackageMergeRequestReviewDiff(baseInput)

	expect(mockModule.readArtifactTreeAtCommit).toHaveBeenNthCalledWith(1, {
		env: baseInput.env,
		repoId: 'repo-1',
		commit: 'base-1',
	})
	expect(mockModule.readArtifactTreeAtCommit).toHaveBeenNthCalledWith(2, {
		env: baseInput.env,
		repoId: 'repo-1',
		commit: 'merge-1',
	})
	expect(mockModule.readPackageMergeCandidateTree).not.toHaveBeenCalled()
	expect(result.diffAvailable).toBe(true)
})

test('merged history diff excludes changes already present at the merge-time base', async () => {
	const mergeTimeBase = 'main-after-other-request'
	mockModule.readArtifactTreeAtCommit.mockImplementation(
		async ({ commit }: { commit: string }) =>
			commit === mergeTimeBase
				? {
						'earlier-request.ts': 'already merged',
						'session-change.ts': 'before',
					}
				: {
						'earlier-request.ts': 'already merged',
						'session-change.ts': 'after',
					},
	)

	const result = await loadPackageMergeRequestReviewDiff({
		...baseInput,
		baseCommit: mergeTimeBase,
	})

	expect(result.diff.files.map((file) => file.path)).toEqual([
		'session-change.ts',
	])
})

test('resolved requests without stored objects render without a diff and explain why', async () => {
	mockModule.readArtifactTreeAtCommit.mockResolvedValueOnce(null)

	const result = await loadPackageMergeRequestReviewDiff(baseInput)

	expect(result).toEqual({
		diff: { files: [], omittedCount: 0 },
		diffAvailable: false,
		diffUnavailableNote:
			'The stored commits are unavailable, so this page has no diff.',
	})
})

test('wrapped missing commit errors render without a diff', async () => {
	mockModule.readArtifactTreeAtCommit.mockRejectedValueOnce(
		wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: 'https://artifacts.test/repo',
			error: Object.assign(new Error('Missing commit object'), {
				code: 'NotFoundError',
			}),
		}),
	)

	const result = await loadPackageMergeRequestReviewDiff(baseInput)

	expect(result).toEqual({
		diff: { files: [], omittedCount: 0 },
		diffAvailable: false,
		diffUnavailableNote:
			'The stored commits are unavailable, so this page has no diff.',
	})
})

test('open requests continue to build a preview from the current base and branch', async () => {
	mockModule.readArtifactTreeAtCommit.mockResolvedValueOnce({
		'index.ts': 'base',
	})
	mockModule.readPackageMergeCandidateTree.mockResolvedValueOnce({
		'index.ts': 'candidate',
	})

	const result = await loadPackageMergeRequestReviewDiff({
		...baseInput,
		status: 'open',
	})

	expect(mockModule.readPackageMergeCandidateTree).toHaveBeenCalledWith({
		env: baseInput.env,
		repoId: 'repo-1',
		defaultBranch: 'main',
		baseCommit: 'main-2',
		branch: 'feature/a',
		headCommit: 'head-1',
		requestId: 'mr-1',
		title: 'Change',
	})
	expect(result.diffAvailable).toBe(true)
})
