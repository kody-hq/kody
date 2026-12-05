import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

/**
 * Codemod writes before this went through a destructive repo session publish
 * that committed with no parent (fixed by "apply writes only changed text
 * files and keeps the parent commit").
 */
export const codemodParentFixAt = '2026-11-16T16:10:56.000Z'

/** A commit Kody wrote to a package's main, not its owner. */
export type KodyAuthoredCommit = {
	commit: string
	codemod_id: string
	written_at: string
}

/**
 * The live published commit when a platform codemod (apply or revert) wrote
 * it. The owner's clone does not have it until they fetch and merge it, so a
 * push from an older main is not a fast-forward.
 */
export async function getKodyAuthoredPublishedCommit(
	db: D1Database,
	input: { userId: OwnerId; packageId: string; publishedCommit: string | null },
): Promise<KodyAuthoredCommit | null> {
	if (!input.publishedCommit) return null
	const row = await db
		.prepare(
			`SELECT runs.codemod_id, items.after_commit, items.created_at
			FROM package_codemod_run_items items
			JOIN package_codemod_runs runs ON runs.id = items.run_id
			WHERE items.user_id = ? AND items.package_id = ? AND items.after_commit = ?
				AND items.status IN ('applied', 'reverted')
			ORDER BY items.created_at DESC
			LIMIT 1`,
		)
		.bind(input.userId, input.packageId, input.publishedCommit)
		.first<Record<string, unknown>>()
	if (!row) return null
	return {
		commit: String(row['after_commit']),
		codemod_id: String(row['codemod_id']),
		written_at: String(row['created_at']),
	}
}

export function describeKodyAuthoredCommit(commit: KodyAuthoredCommit) {
	return `Kody wrote ${commit.commit} to this package (codemod ${commit.codemod_id}, ${commit.written_at}); it is not from you. ${describeMergeBeforePush(commit.commit)}`
}

/**
 * Codemod commits written before the parent fix are parentless roots, so a
 * plain merge refuses them. Kody may add a repair commit that reconnects the
 * cut history (adminPackageHistoryRepair), but never rewrites history: those
 * roots stay in owners' histories.
 */
export function describeMergeBeforePush(commit: string) {
	return `Fetch and merge it before you push: fetch from the Kody remote that packageGetGitRemote setup_commands add as kody (git -c http.extraHeader='Authorization: Bearer <its token>' fetch kody), then git merge --allow-unrelated-histories ${commit}.`
}
