/**
 * soft-delete-read-filter: opt-out — orphan detection counts soft-deleted
 * packages as present, so these reads include them on purpose.
 */
import { liveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const orphanedEntitySourcesMaxLimit = 100
/** Stays safely below D1's 100 bound-parameter limit alongside cutoff, lease-clock, and limit bindings. */
export const orphanedEntitySourcesMaxSourceIds = 90
/** Minimum age before an unclaimed source can be treated as orphaned (protects in-flight saves, forks, and copies). */
export const orphanedEntitySourcesDefaultMinAgeMinutes = 60
/** Upper bound (1 year) so `orphanCutoffIso` always produces a valid ISO timestamp. */
export const orphanedEntitySourcesMaxMinAgeMinutes = 525_600

export type OrphanedPackageEntitySource = {
	id: string
	userId: string
	entityId: string
	hasPublishedCommit: boolean
	hasServingCommit: boolean
	createdAt: string
	updatedAt: string
}

type OrphanedPackageEntitySourceRow = {
	id: string
	user_id: string
	entity_id: string
	published_commit: string | null
	serving_commit: string | null
	created_at: string
	updated_at: string
}

function orphanCutoffIso(nowIso: string, minAgeMinutes?: number): string {
	const minutes = Math.min(
		Math.max(minAgeMinutes ?? orphanedEntitySourcesDefaultMinAgeMinutes, 0),
		orphanedEntitySourcesMaxMinAgeMinutes,
	)
	return new Date(Date.parse(nowIso) - minutes * 60_000).toISOString()
}

/**
 * Live `entity_sources` rows with `entity_kind = 'package'` that are older than
 * the grace window, have no active `community_fork_claims` lease for the owner,
 * have no `saved_packages` row (soft-deleted rows count as present, matched by
 * `source_id` or `id = entity_id`), and have no `community_forks` row reserving
 * the source or package id.
 */
export async function listOrphanedPackageEntitySources(
	db: D1Database,
	options: {
		limit?: number
		sourceIds?: ReadonlyArray<string>
		minAgeMinutes?: number
		now?: () => string
	} = {},
): Promise<Array<OrphanedPackageEntitySource>> {
	const limit = Math.min(
		Math.max(options.limit ?? orphanedEntitySourcesMaxLimit, 1),
		orphanedEntitySourcesMaxLimit,
	)
	const requestedIds = options.sourceIds
		? [...new Set(options.sourceIds.filter((id) => id.length > 0))].slice(
				0,
				orphanedEntitySourcesMaxSourceIds,
			)
		: null
	if (requestedIds && requestedIds.length === 0) return []

	const nowIso = (options.now ?? (() => new Date().toISOString()))()
	const cutoffIso = orphanCutoffIso(nowIso, options.minAgeMinutes)

	const idFilter = requestedIds
		? `AND s.id IN (${requestedIds.map(() => '?').join(', ')})`
		: ''
	const bindings: Array<unknown> = requestedIds
		? [cutoffIso, cutoffIso, ...requestedIds, nowIso, limit]
		: [cutoffIso, cutoffIso, nowIso, limit]

	const { results } = await db
		.prepare(
			`SELECT
				s.id,
				s.user_id,
				s.entity_id,
				s.published_commit,
				s.serving_commit,
				s.created_at,
				s.updated_at
			FROM entity_sources s
			WHERE s.entity_kind = 'package'
				AND ${liveDeletedAtSql('s')}
				AND s.created_at <= ?
				AND s.updated_at <= ?
				${idFilter}
				AND NOT EXISTS (
					SELECT 1 FROM saved_packages p
					WHERE p.source_id = s.id OR p.id = s.entity_id
				)
				AND NOT EXISTS (
					SELECT 1 FROM community_forks f
					WHERE f.forked_source_id = s.id OR f.forked_package_id = s.entity_id
				)
				AND NOT EXISTS (
					SELECT 1 FROM community_fork_claims c
					WHERE c.owner_id = s.user_id AND c.expires_at > ?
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
		hasPublishedCommit: row.published_commit !== null,
		hasServingCommit: row.serving_commit !== null,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}))
}

/**
 * Preview by default; `apply` atomically soft-deletes each orphan
 * `entity_sources` row (setting `deleted_at` without hard-deleting rows or
 * touching live package history). The `UPDATE` rechecks age and absence of
 * `saved_packages`, `community_forks`, and active `community_fork_claims`
 * leases in the same SQL statement so rows claimed concurrently are skipped
 * without a TOCTOU gap.
 */
export async function cleanupOrphanedPackageEntitySources(input: {
	env: Env
	apply: boolean
	limit?: number
	sourceIds?: ReadonlyArray<string>
	minAgeMinutes?: number
	now?: () => string
}): Promise<{
	applied: boolean
	softDeletedCount: number
	skippedCount: number
	orphans: Array<OrphanedPackageEntitySource>
}> {
	const nowIso = (input.now ?? (() => new Date().toISOString()))()
	const cutoffIso = orphanCutoffIso(nowIso, input.minAgeMinutes)
	const orphans = await listOrphanedPackageEntitySources(input.env.APP_DB, {
		limit: input.limit,
		sourceIds: input.sourceIds,
		minAgeMinutes: input.minAgeMinutes,
		now: () => nowIso,
	})
	if (!input.apply) {
		return {
			applied: false,
			softDeletedCount: 0,
			skippedCount: 0,
			orphans,
		}
	}

	let softDeletedCount = 0
	let skippedCount = 0
	for (const orphan of orphans) {
		const result = await input.env.APP_DB.prepare(
			`UPDATE entity_sources
			SET deleted_at = ?, updated_at = ?
			WHERE id = ?
				AND user_id = ?
				AND entity_kind = 'package'
				AND deleted_at IS NULL
				AND created_at <= ?
				AND updated_at <= ?
				AND NOT EXISTS (
					SELECT 1 FROM saved_packages p
					WHERE p.source_id = entity_sources.id OR p.id = entity_sources.entity_id
				)
				AND NOT EXISTS (
					SELECT 1 FROM community_forks f
					WHERE f.forked_source_id = entity_sources.id OR f.forked_package_id = entity_sources.entity_id
				)
				AND NOT EXISTS (
					SELECT 1 FROM community_fork_claims c
					WHERE c.owner_id = entity_sources.user_id AND c.expires_at > ?
				)`,
		)
			.bind(
				nowIso,
				nowIso,
				orphan.id,
				orphan.userId,
				cutoffIso,
				cutoffIso,
				nowIso,
			)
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
