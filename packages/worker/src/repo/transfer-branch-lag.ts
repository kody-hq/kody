export async function hasUnreconciledTransfer(
	db: D1Database,
	sourceId: string,
	publishedCommit: string | null,
) {
	if (!publishedCommit) return false
	return Boolean(
		await db
			.prepare(
				`SELECT 1 FROM package_transfer_staged_releases
			 WHERE source_id = ? AND staged_commit = ? AND state IN ('pending', 'parked')`,
			)
			.bind(sourceId, publishedCommit)
			.first(),
	)
}

export const transferBranchLagMessage =
	'The package source branch has not caught up to the published transfer release. Reconcile the branch before pushing or publishing.'
