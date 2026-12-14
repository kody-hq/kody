import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export async function readTransferArtifactPublication(
	db: D1Database | undefined,
	input: { sourceId: string; publishedCommit: string },
) {
	if (!db) return undefined
	const row = await db
		.prepare(
			`SELECT transfer_id FROM committed_org_transfer_artifact_publications
		 WHERE source_id = ? AND published_commit = ?`,
		)
		.bind(input.sourceId, input.publishedCommit)
		.first<{ transfer_id: string }>()
	return row?.transfer_id
}

export async function listTransferArtifactPublications(
	db: D1Database,
	userId: string,
) {
	const result = await db
		.prepare(
			`SELECT p.source_id, p.published_commit, p.transfer_id
		 FROM committed_org_transfer_artifact_publications p
		 INNER JOIN entity_sources s ON s.id = p.source_id
		 WHERE s.user_id = ?${andLiveDeletedAtSql('s')}`,
		)
		.bind(userId)
		.all<{ source_id: string; published_commit: string; transfer_id: string }>()
	return result.results
}
