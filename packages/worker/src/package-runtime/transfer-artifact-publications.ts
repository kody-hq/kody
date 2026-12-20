// soft-delete-read-filter: opt-out (account exports inventory retained sources)
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'

const inFlightTransferArtifactPublications = isolateState(() =>
	createPromiseLruCacheByBinding<string | undefined>({
		retainSettled: false,
		retryInFlightRejection: 'ended-request',
	}),
)

function publicationCacheKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${input.sourceId}\0${input.publishedCommit}`
}

export async function readTransferArtifactPublication(
	db: D1Database | undefined,
	input: { sourceId: string; publishedCommit: string },
) {
	if (!db) return undefined
	return await inFlightTransferArtifactPublications.current
		.for(db)
		.getOrCreate({
			cacheKey: publicationCacheKey(input),
			create: async () => {
				const row = await db
					.prepare(
						`SELECT transfer_id FROM committed_org_transfer_artifact_publications
			 WHERE source_id = ? AND published_commit = ?`,
					)
					.bind(input.sourceId, input.publishedCommit)
					.first<{ transfer_id: string }>()
				return row?.transfer_id
			},
		})
}

export async function listRetainedTransferArtifactPublications(
	db: D1Database,
	userId: string,
) {
	const result = await db
		.prepare(
			`SELECT p.source_id, p.published_commit, p.transfer_id
		 FROM committed_org_transfer_artifact_publications p
		 INNER JOIN entity_sources s ON s.id = p.source_id
		 WHERE s.user_id = ?`,
		)
		.bind(userId)
		.all<{ source_id: string; published_commit: string; transfer_id: string }>()
	return result.results
}

export async function readTransferArtifactPublicationWithClock(
	db: D1Database | undefined,
	input: { sourceId: string; publishedCommit: string },
) {
	if (!db) return null
	return db
		.prepare(
			`SELECT p.transfer_id, t.committed_at_ms FROM committed_org_transfer_artifact_publications p
		 JOIN org_transfer_staging t ON t.transfer_id = p.transfer_id
		 WHERE p.source_id = ? AND p.published_commit = ?`,
		)
		.bind(input.sourceId, input.publishedCommit)
		.first<{ transfer_id: string; committed_at_ms: number | null }>()
}
