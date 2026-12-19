export async function listPreviouslyServedPackageAppCommits(
	db: D1Database,
	input: {
		packageId: string
		ownerUserId: string
		currentCommit: string
		publicOnly: boolean
		sourceId: string
	},
) {
	const { results } = await db
		.prepare(
			`WITH history AS (
				SELECT published_commit, MAX(served_at) AS last_served_at
				FROM package_app_served_commits
				WHERE package_id = ? AND owner_user_id = ?
					AND published_commit != ? AND internet_visible >= ?
				GROUP BY published_commit
				ORDER BY last_served_at DESC, published_commit
				LIMIT 5
			)
			SELECT history.published_commit, p.transfer_id, t.committed_at_ms
			FROM history
			LEFT JOIN committed_org_transfer_artifact_publications p
				ON p.source_id = ? AND p.published_commit = history.published_commit
			LEFT JOIN org_transfer_staging t ON t.transfer_id = p.transfer_id
			ORDER BY history.last_served_at DESC, history.published_commit`,
		)
		.bind(
			input.packageId,
			input.ownerUserId,
			input.currentCommit,
			input.publicOnly ? 1 : 0,
			input.sourceId,
		)
		.all<{
			published_commit: string
			transfer_id: string | null
			committed_at_ms: number | null
		}>()
	return results.map(({ published_commit, transfer_id, committed_at_ms }) => ({
		publishedCommit: published_commit,
		publication: transfer_id === null ? null : { transfer_id, committed_at_ms },
	}))
}
