/**
 * soft-delete-read-filter: opt-out — orphan detection counts soft-deleted
 * packages as present, so these reads include them on purpose.
 */
import { liveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const orphanedEntitySourcesMaxLimit = 100

export type OrphanedPackageEntitySource = {
	id: string
	userId: string
	entityId: string
	repoId: string
	publishedCommit: string | null
	servingCommit: string | null
	createdAt: string
	updatedAt: string
}

type OrphanedPackageEntitySourceRow = {
	id: string
	user_id: string
	entity_id: string
	repo_id: string
	published_commit: string | null
	serving_commit: string | null
	created_at: string
	updated_at: string
}

/**
 * Live `entity_sources` rows with `entity_kind = 'package'` that have no
 * `saved_packages` row (soft-deleted rows count as present, matched by
 * `source_id` or `id = entity_id`) and no `community_forks` row reserving the
 * source or package id.
 */
export async function listOrphanedPackageEntitySources(
	db: D1Database,
	options: { limit?: number; sourceIds?: ReadonlyArray<string> } = {},
): Promise<Array<OrphanedPackageEntitySource>> {
	const limit = Math.min(
		Math.max(options.limit ?? orphanedEntitySourcesMaxLimit, 1),
		orphanedEntitySourcesMaxLimit,
	)
	const requestedIds = options.sourceIds
		? [...new Set(options.sourceIds.filter((id) => id.length > 0))].slice(
				0,
				orphanedEntitySourcesMaxLimit,
			)
		: null
	if (requestedIds && requestedIds.length === 0) return []

	const idFilter = requestedIds
		? `AND s.id IN (${requestedIds.map(() => '?').join(', ')})`
		: ''
	const bindings: Array<unknown> = requestedIds
		? [...requestedIds, limit]
		: [limit]

	const { results } = await db
		.prepare(
			`SELECT
				s.id,
				s.user_id,
				s.entity_id,
				s.repo_id,
				s.published_commit,
				s.serving_commit,
				s.created_at,
				s.updated_at
			FROM entity_sources s
			WHERE s.entity_kind = 'package'
				AND ${liveDeletedAtSql('s')}
				${idFilter}
				AND NOT EXISTS (
					SELECT 1 FROM saved_packages p
					WHERE p.source_id = s.id OR p.id = s.entity_id
				)
				AND NOT EXISTS (
					SELECT 1 FROM community_forks f
					WHERE f.forked_source_id = s.id OR f.forked_package_id = s.entity_id
				)
			ORDER BY s.user_id, s.id
			LIMIT ?`,
		)
		.bind(...bindings)
		.all<OrphanedPackageEntitySourceRow>()

	return results.map((row) => ({
		id: row.id,
		userId: row.user_id,
		entityId: row.entity_id,
		repoId: row.repo_id,
		publishedCommit: row.published_commit,
		servingCommit: row.serving_commit,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}))
}

async function entitySourceIsClaimed(
	db: D1Database,
	input: { id: string; entityId: string },
) {
	const row = await db
		.prepare(
			`SELECT 1 AS claimed FROM saved_packages
			WHERE source_id = ? OR id = ?
			UNION ALL
			SELECT 1 AS claimed FROM community_forks
			WHERE forked_source_id = ? OR forked_package_id = ?
			LIMIT 1`,
		)
		.bind(input.id, input.entityId, input.id, input.entityId)
		.first<{ claimed: number }>()
	return row !== null
}

/**
 * Preview by default; `apply` soft-deletes each orphan `entity_sources` row
 * (setting `deleted_at` without hard-deleting rows or touching live package
 * history). Each row is rechecked right before soft-deleting; rows claimed by
 * a package or fork since the listing are skipped.
 */
export async function cleanupOrphanedPackageEntitySources(input: {
	env: Env
	apply: boolean
	limit?: number
	sourceIds?: ReadonlyArray<string>
	now?: () => string
}): Promise<{
	applied: boolean
	softDeletedCount: number
	skippedCount: number
	orphans: Array<OrphanedPackageEntitySource>
}> {
	const orphans = await listOrphanedPackageEntitySources(input.env.APP_DB, {
		limit: input.limit,
		sourceIds: input.sourceIds,
	})
	if (!input.apply) {
		return {
			applied: false,
			softDeletedCount: 0,
			skippedCount: 0,
			orphans,
		}
	}

	const now = (input.now ?? (() => new Date().toISOString()))()
	let softDeletedCount = 0
	let skippedCount = 0
	for (const orphan of orphans) {
		if (
			await entitySourceIsClaimed(input.env.APP_DB, {
				id: orphan.id,
				entityId: orphan.entityId,
			})
		) {
			skippedCount++
			continue
		}
		const result = await input.env.APP_DB.prepare(
			`UPDATE entity_sources
			SET deleted_at = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND entity_kind = 'package' AND deleted_at IS NULL`,
		)
			.bind(now, now, orphan.id, orphan.userId)
			.run()
		if ((result.meta.changes ?? 0) > 0) softDeletedCount++
		else skippedCount++
	}

	return {
		applied: true,
		softDeletedCount,
		skippedCount,
		orphans,
	}
}
