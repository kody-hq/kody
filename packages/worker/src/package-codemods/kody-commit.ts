import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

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

/** Pre-fix codemod commits are parentless roots, so a plain merge refuses them. */
export function describeMergeBeforePush(commit: string) {
	return `Fetch and merge it before you push (git fetch kody with the http.extraHeader from packageGetGitRemote setup_commands, then git merge --allow-unrelated-histories ${commit}).`
}
