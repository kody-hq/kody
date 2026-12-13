export async function listPreviouslyServedPackageAppCommits(
  db: D1Database,
  input: {
    packageId: string;
    ownerUserId: string;
    currentCommit: string;
    publicOnly: boolean;
  },
) {
  const { results } = await db
    .prepare(
      `SELECT published_commit FROM package_app_served_commits
			WHERE package_id = ? AND owner_user_id = ?
				AND published_commit != ? AND internet_visible >= ?
			GROUP BY published_commit
			ORDER BY MAX(served_at) DESC, published_commit
			LIMIT 5`,
    )
    .bind(
      input.packageId,
      input.ownerUserId,
      input.currentCommit,
      input.publicOnly ? 1 : 0,
    )
    .all<{ published_commit: string }>();
  return results.map((row) => row.published_commit);
}
