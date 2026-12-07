import { expect, test, vi } from 'vitest'
import { seed } from '#worker/test-support/org-transfer.ts'
import {
	hasTransferWriteBlock,
	hasUnreconciledTransfer,
} from './transfer-branch-lag.ts'

test.each([
	{ state: 'parked', branch: 'main', commit: 'commit-1', allowed: true },
	{ state: 'parked', branch: 'main', commit: 'older-commit', allowed: false },
	{
		state: 'parked',
		branch: 'new-default',
		commit: 'commit-1',
		allowed: false,
	},
	{ state: 'pending', branch: 'main', commit: 'commit-1', allowed: false },
])(
	'recovers a $state transfer from $branch at $commit only if aligned',
	async ({ state, branch, commit, allowed }) => {
		const { sqlite, db } = await seed()
		const sourceId = 'src-alpha'
		const repoId = 'repo-alpha'
		const publishedCommit = 'commit-1'
		sqlite
			.prepare(
				`INSERT INTO package_transfer_staged_releases (
			repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at, state, reason
		) VALUES (?, 'refs/kody/staged/fixture', ?, 'main', 'previous', ?, 0, ?, 'Lost confirmation')`,
			)
			.run(repoId, sourceId, publishedCommit, state)
		const readHead = vi.fn(async () => ({ branch, commit }))
		const write = () =>
			hasTransferWriteBlock({ db, sourceId, repoId, publishedCommit, readHead })
		expect(await write()).toBe(!allowed)
		expect(await hasUnreconciledTransfer(db, sourceId, publishedCommit)).toBe(
			!allowed,
		)
		expect(
			sqlite
				.prepare('SELECT state, reason FROM package_transfer_staged_releases')
				.get(),
		).toEqual(
			allowed
				? { state: 'reconciled', reason: null }
				: { state, reason: 'Lost confirmation' },
		)
		if (allowed) expect(await write()).toBe(false)
		expect(readHead).toHaveBeenCalledTimes(state === 'pending' ? 0 : 1)
	},
)
