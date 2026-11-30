import { createWorkspaceStateBackend } from '@cloudflare/shell'
import { expect, test, vi } from 'vitest'
import type { RepoSession } from '../repo/repo-session-do.ts'
import { setCommonSessionFixtures } from '#worker/test-support/repo-session-do.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'

export function registerRepoSessionEditLimitTests({
	repoSession,
	seedWorkspace,
	maxRepoSourceFileDiffLines,
}: {
	repoSession: () => InstanceType<typeof RepoSession>
	seedWorkspace: (
		files: Record<string, string>,
		options?: { glob?: boolean },
	) => void
	maxRepoSourceFileDiffLines: number
}) {
	const session = {
		sessionId: 'session-1',
		userId: ownerIdFromStored('user-1'),
	}

	function lastWorkspaceBackend() {
		return vi.mocked(createWorkspaceStateBackend).mock.results.at(-1)
			?.value as {
			applyEditPlan: ReturnType<typeof vi.fn>
		}
	}

	test('applyEdits rejects a write over the unified-diff line limit before applyEditPlan', async () => {
		setCommonSessionFixtures()

		await expect(
			repoSession().applyEdits({
				...session,
				edits: [
					{
						kind: 'write',
						path: 'assets/extracted.txt',
						content: `${'line\n'.repeat(maxRepoSourceFileDiffLines)}last`,
					},
				],
			}),
		).rejects.toThrow(
			/"assets\/extracted\.txt".*line limit for repo session unified diffs/s,
		)
		expect(lastWorkspaceBackend().applyEditPlan).not.toHaveBeenCalled()
	})

	test('applyEdits rejects replace on an existing file over the unified-diff line limit', async () => {
		setCommonSessionFixtures()
		seedWorkspace(
			{
				'assets/huge.txt': `${'old\n'.repeat(maxRepoSourceFileDiffLines)}tail`,
			},
			{ glob: false },
		)

		await expect(
			repoSession().applyEdits({
				...session,
				edits: [
					{
						kind: 'replace',
						path: 'assets/huge.txt',
						search: 'tail',
						replacement: 'next',
					},
				],
			}),
		).rejects.toThrow(
			/"assets\/huge\.txt".*line limit for repo session unified diffs/s,
		)
		expect(lastWorkspaceBackend().applyEditPlan).not.toHaveBeenCalled()
	})

	test('applyEdits remaps raw Cloudflare shell EFBIG from applyEditPlan', async () => {
		setCommonSessionFixtures()
		vi.mocked(createWorkspaceStateBackend).mockImplementationOnce(
			() =>
				({
					planEdits: vi.fn(),
					applyEditPlan: vi.fn(async () => {
						throw new Error(
							'EFBIG: content too large for diff (max 10000 lines)',
						)
					}),
					walkTree: vi.fn(),
				}) as unknown as ReturnType<typeof createWorkspaceStateBackend>,
		)

		await expect(
			repoSession().applyEdits({
				...session,
				edits: [
					{
						kind: 'write',
						path: 'src/small.ts',
						content: 'export const ok = true\n',
					},
				],
			}),
		).rejects.toThrow(
			/"src\/small\.ts".*line limit for repo session unified diffs/s,
		)
	})

	test('applyEdits composes multiple replace edits to the same file instead of keeping only the last', async () => {
		setCommonSessionFixtures()
		const lines = ['accountId', 'value', 'extra']
		seedWorkspace(
			{
				'src/ci-secrets.ts': [
					...lines.map((name) => `const ${name} = status.accountId`),
					'',
				].join('\n'),
			},
			{ glob: false },
		)

		const result = await repoSession().applyEdits({
			...session,
			edits: lines.map((name) => ({
				kind: 'replace' as const,
				path: 'src/ci-secrets.ts',
				search: `const ${name} = status.accountId`,
				replacement: `const ${name} = accountId`,
			})),
		})

		// Planner unit tests cover stepwise composition; here assert applyEdits
		// routes through that planner (shell planEdits would keep only the last).
		const composed = [
			'const accountId = accountId',
			'const value = accountId',
			'const extra = accountId',
			'',
		].join('\n')
		expect(lastWorkspaceBackend().applyEditPlan).toHaveBeenCalledWith(
			expect.objectContaining({
				totalChanged: 3,
				edits: expect.arrayContaining([
					expect.objectContaining({ changed: true, content: composed }),
				]),
			}),
			expect.objectContaining({ dryRun: undefined }),
		)
		expect(result.totalChanged).toBe(3)
		expect(result.edits.at(-1)?.content).toBe(composed)
	})
}
