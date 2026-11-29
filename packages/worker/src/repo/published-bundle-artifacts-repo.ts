import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import { errorCauseChainIncludes } from '@kody-internal/shared/error-message.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type PublishedBundleArtifactRecord = {
	id: string
	userId: string
	sourceId: string
	publishedCommit: string
	artifactKind: string
	artifactName: string | null
	entryPoint: string
	kvKey: string
	dependenciesJson: string
	/** Where the stored artifact was built; null for a row written before it was recorded. */
	builtIn: PublishedBundleArtifactBuiltIn | null
	/** Execution context name when `builtIn` is `context`. */
	builtContextName: string | null
	/** SHA-256 of the stored modules; see `bundleArtifactSha256`. */
	bundleSha256: string | null
	createdAt: string
	updatedAt: string
}

/** Kody cloud, the publisher's CLI, or one of their execution contexts. */
export type PublishedBundleArtifactBuiltIn = 'cloud' | 'cli' | 'context'

function toBuiltIn(value: unknown): PublishedBundleArtifactBuiltIn | null {
	return value === 'cloud' || value === 'cli' || value === 'context'
		? value
		: null
}

export type PublishedBundleArtifactUpsertInput = {
	userId: string
	sourceId: string
	publishedCommit: string
	artifactKind: string
	artifactName: string | null
	entryPoint: string
	kvKey: string
	dependenciesJson: string
	builtIn?: PublishedBundleArtifactBuiltIn | null
	builtContextName?: string | null
	bundleSha256?: string | null
}

export type StaticDependentBundleArtifactRow = {
	packageId: string
	packageKodyId: string
	packageName: string
	sourceId: string
	publishedCommit: string | null
	artifactKind: string
	artifactName: string | null
	entryPoint: string
	packageStale: boolean
	matchingArtifactCount: number
	matchingEntrypointCount: number
	packageBundledDependencyCommit: string | null
	bundledDependencyCommit: string | null
}

export type StaticDependentBundleArtifactCounts = {
	totalPackages: number
	stalePackages: number
}

function mapRow(row: Record<string, unknown>): PublishedBundleArtifactRecord {
	return {
		id: String(row['id']),
		userId: String(row['user_id']),
		sourceId: String(row['source_id']),
		publishedCommit: String(row['published_commit']),
		artifactKind: String(row['artifact_kind']),
		artifactName:
			row['artifact_name'] == null ? null : String(row['artifact_name']),
		entryPoint: String(row['entry_point']),
		kvKey: String(row['kv_key']),
		dependenciesJson: String(row['dependencies_json'] ?? '[]'),
		builtIn: toBuiltIn(row['built_in']),
		builtContextName:
			typeof row['built_context_name'] === 'string'
				? row['built_context_name']
				: null,
		bundleSha256:
			typeof row['bundle_sha256'] === 'string' ? row['bundle_sha256'] : null,
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

function mapStaticDependentBundleArtifactRow(
	row: Record<string, unknown>,
): StaticDependentBundleArtifactRow {
	return {
		packageId: String(row['package_id']),
		packageKodyId: String(row['package_kody_id']),
		packageName: String(row['package_name']),
		sourceId: String(row['source_id']),
		publishedCommit:
			row['published_commit'] == null ? null : String(row['published_commit']),
		artifactKind: String(row['artifact_kind']),
		artifactName:
			row['artifact_name'] == null ? null : String(row['artifact_name']),
		entryPoint: String(row['entry_point']),
		packageStale: Number(row['package_stale'] ?? 0) === 1,
		matchingArtifactCount: Number(row['matching_artifact_count'] ?? 0),
		matchingEntrypointCount: Number(row['matching_entrypoint_count'] ?? 0),
		packageBundledDependencyCommit:
			row['package_bundled_dependency_commit'] == null
				? null
				: String(row['package_bundled_dependency_commit']),
		bundledDependencyCommit:
			row['bundled_dependency_commit'] == null
				? null
				: String(row['bundled_dependency_commit']),
	}
}

export type PublishedBundleArtifactIdentity = {
	sourceId: string
	artifactKind: string
	artifactName: string | null
	entryPoint: string
}

/**
 * Stable key for identity rows. Matches the unique index's
 * `COALESCE(artifact_name, '')` null-vs-empty equivalence.
 */
export function publishedBundleArtifactIdentityKey(
	identity: PublishedBundleArtifactIdentity,
) {
	return [
		identity.sourceId,
		identity.artifactKind,
		identity.artifactName ?? '',
		identity.entryPoint,
	].join('\0')
}

export const getPublishedBundleArtifactByIdentity = Effect.fn(
	'published-bundle-artifacts-repo.getPublishedBundleArtifactByIdentity',
)(function* (
	db: D1Database,
	input: {
		userId: string
		sourceId: string
		artifactKind: string
		artifactName: string | null
		entryPoint: string
	},
) {
	const row = yield* d1(
		'published-bundle-artifacts-repo.getPublishedBundleArtifactByIdentity',
		() =>
			db
				.prepare(
					`SELECT * FROM published_bundle_artifacts
			WHERE user_id = ? AND source_id = ? AND artifact_kind = ?
				AND COALESCE(artifact_name, '') = COALESCE(?, '')
				AND entry_point = ?
			LIMIT 1`,
				)
				.bind(
					input.userId,
					input.sourceId,
					input.artifactKind,
					input.artifactName,
					input.entryPoint,
				)
				.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return row ? mapRow(row) : null
})

/**
 * Batch form of {@link getPublishedBundleArtifactByIdentity}. One (or a few
 * chunked) SELECT(s) for many identities, preserving COALESCE null-vs-empty
 * artifact_name matching. Returns at most one row per identity key.
 */
export const listPublishedBundleArtifactsByIdentities = Effect.fn(
	'published-bundle-artifacts-repo.listPublishedBundleArtifactsByIdentities',
)(function* (
	db: D1Database,
	input: {
		userId: string
		identities: ReadonlyArray<PublishedBundleArtifactIdentity>
	},
): Effect.fn.Return<Map<string, PublishedBundleArtifactRecord>, unknown> {
	const uniqueByKey = new Map<string, PublishedBundleArtifactIdentity>()
	for (const identity of input.identities) {
		const key = publishedBundleArtifactIdentityKey(identity)
		if (!uniqueByKey.has(key)) uniqueByKey.set(key, identity)
	}
	const uniqueIdentities = [...uniqueByKey.values()]
	const found = new Map<string, PublishedBundleArtifactRecord>()
	if (uniqueIdentities.length === 0) return found

	// user_id + (source_id, artifact_kind, artifact_name, entry_point) per identity
	const bindsPerIdentity = 4
	const maxIdentitiesPerChunk = Math.max(
		1,
		Math.floor((maxD1BoundParameters - 1) / bindsPerIdentity),
	)
	for (const identityChunk of chunkArray(
		uniqueIdentities,
		maxIdentitiesPerChunk,
	)) {
		const clauses = identityChunk
			.map(
				() =>
					`(source_id = ? AND artifact_kind = ? AND COALESCE(artifact_name, '') = COALESCE(?, '') AND entry_point = ?)`,
			)
			.join(' OR ')
		const binds: Array<string | null> = [input.userId]
		for (const identity of identityChunk) {
			binds.push(
				identity.sourceId,
				identity.artifactKind,
				identity.artifactName,
				identity.entryPoint,
			)
		}
		const result = yield* d1(
			'published-bundle-artifacts-repo.listPublishedBundleArtifactsByIdentities',
			() =>
				db
					.prepare(
						`SELECT * FROM published_bundle_artifacts
				WHERE user_id = ? AND (${clauses})`,
					)
					.bind(...binds)
					.all<Record<string, unknown>>(),
		).pipe(Effect.mapError(outboundCause))
		for (const row of result.results ?? []) {
			const mapped = mapRow(row)
			found.set(
				publishedBundleArtifactIdentityKey({
					sourceId: mapped.sourceId,
					artifactKind: mapped.artifactKind,
					artifactName: mapped.artifactName,
					entryPoint: mapped.entryPoint,
				}),
				mapped,
			)
		}
	}
	return found
})

export const countStaticDependentBundleArtifactPackages = Effect.fn(
	'published-bundle-artifacts-repo.countStaticDependentBundleArtifactPackages',
)(function* (
	db: D1Database,
	input: {
		userId: string
		sourceId: string
		currentDependencyCommit: string
	},
): Effect.fn.Return<StaticDependentBundleArtifactCounts, unknown> {
	const row = yield* d1(
		'published-bundle-artifacts-repo.countStaticDependentBundleArtifactPackages',
		() =>
			db
				.prepare(
					`WITH matching AS (
				SELECT
					p.id AS package_id,
					CASE
						WHEN json_extract(dependency.value, '$.publishedCommit') IS NULL
							OR json_extract(dependency.value, '$.publishedCommit') != ?
						THEN 1
						ELSE 0
					END AS stale
				FROM published_bundle_artifacts AS artifact
				JOIN json_each(artifact.dependencies_json) AS dependency
				JOIN entity_sources AS source
					ON source.id = artifact.source_id
					AND source.user_id = artifact.user_id
					AND source.entity_kind = 'package'
				JOIN saved_packages AS p
					ON p.id = source.entity_id
					AND p.user_id = artifact.user_id
				WHERE artifact.user_id = ?
					AND artifact.source_id != ?
					AND artifact.published_commit = source.published_commit
					AND json_extract(dependency.value, '$.sourceId') = ?
					AND json_extract(dependency.value, '$.transitive') IS NULL
					${andLiveDeletedAtSql('source')}${andLiveDeletedAtSql('p')}
			)
			SELECT
				COUNT(DISTINCT package_id) AS total_packages,
				COUNT(DISTINCT CASE WHEN stale = 1 THEN package_id END) AS stale_packages
			FROM matching`,
				)
				.bind(
					input.currentDependencyCommit,
					input.userId,
					input.sourceId,
					input.sourceId,
				)
				.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return {
		totalPackages: Number(row?.['total_packages'] ?? 0),
		stalePackages: Number(row?.['stale_packages'] ?? 0),
	}
})

export const listStaticDependentBundleArtifactRows = Effect.fn(
	'published-bundle-artifacts-repo.listStaticDependentBundleArtifactRows',
)(function* (
	db: D1Database,
	input: {
		userId: string
		sourceId: string
		currentDependencyCommit: string
		packageLimit: number
		artifactsPerPackageLimit: number
	},
) {
	const result = yield* d1(
		'published-bundle-artifacts-repo.listStaticDependentBundleArtifactRows',
		() =>
			db
				.prepare(
					`WITH matching AS (
				SELECT
					p.id AS package_id,
					p.kody_id AS package_kody_id,
					p.name AS package_name,
					artifact.source_id,
					source.published_commit,
					artifact.artifact_kind,
					artifact.artifact_name,
					artifact.entry_point,
					json_extract(dependency.value, '$.publishedCommit') AS bundled_dependency_commit,
					CASE
						WHEN json_extract(dependency.value, '$.publishedCommit') IS NULL
							OR json_extract(dependency.value, '$.publishedCommit') != ?
						THEN 1
						ELSE 0
					END AS stale
				FROM published_bundle_artifacts AS artifact
				JOIN json_each(artifact.dependencies_json) AS dependency
				JOIN entity_sources AS source
					ON source.id = artifact.source_id
					AND source.user_id = artifact.user_id
					AND source.entity_kind = 'package'
				JOIN saved_packages AS p
					ON p.id = source.entity_id
					AND p.user_id = artifact.user_id
				WHERE artifact.user_id = ?
					AND artifact.source_id != ?
					AND artifact.published_commit = source.published_commit
					AND json_extract(dependency.value, '$.sourceId') = ?
					AND json_extract(dependency.value, '$.transitive') IS NULL
					${andLiveDeletedAtSql('source')}${andLiveDeletedAtSql('p')}
			),
			package_rollup AS (
				SELECT
					package_id,
					MAX(stale) AS package_stale,
					COUNT(*) AS matching_artifact_count,
					COUNT(DISTINCT entry_point) AS matching_entrypoint_count,
					CASE
						WHEN COUNT(DISTINCT COALESCE(bundled_dependency_commit, '__missing__')) = 1
						THEN MIN(bundled_dependency_commit)
						ELSE NULL
					END AS package_bundled_dependency_commit
				FROM matching
				GROUP BY package_id
			),
			entrypoint_representatives AS (
				SELECT
					matching.*,
					package_rollup.package_stale,
					package_rollup.matching_artifact_count,
					package_rollup.matching_entrypoint_count,
					package_rollup.package_bundled_dependency_commit,
					ROW_NUMBER() OVER (
						PARTITION BY matching.package_id, matching.entry_point
						ORDER BY stale DESC, artifact_kind ASC, COALESCE(artifact_name, '') ASC, entry_point ASC
					) AS entrypoint_artifact_rank
				FROM matching
				JOIN package_rollup
					ON package_rollup.package_id = matching.package_id
			),
			ranked_entrypoints AS (
				SELECT
					entrypoint_representatives.*,
					ROW_NUMBER() OVER (
						PARTITION BY package_id
						ORDER BY stale DESC, entry_point ASC
					) AS entrypoint_rank
				FROM entrypoint_representatives
				WHERE entrypoint_artifact_rank = 1
			),
			ranked_packages AS (
				SELECT
					ranked_entrypoints.*,
					DENSE_RANK() OVER (
						ORDER BY package_stale DESC, package_name ASC, package_id ASC
					) AS package_rank
				FROM ranked_entrypoints
			)
			SELECT
				package_id,
				package_kody_id,
				package_name,
				source_id,
				published_commit,
				artifact_kind,
				artifact_name,
				entry_point,
				package_stale,
				matching_artifact_count,
				matching_entrypoint_count,
				package_bundled_dependency_commit,
				bundled_dependency_commit
			FROM ranked_packages
			WHERE package_rank <= ? AND entrypoint_rank <= ?
			ORDER BY package_rank ASC, entrypoint_rank ASC`,
				)
				.bind(
					input.currentDependencyCommit,
					input.userId,
					input.sourceId,
					input.sourceId,
					input.packageLimit,
					input.artifactsPerPackageLimit,
				)
				.all<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map(mapStaticDependentBundleArtifactRow)
})

export const listPublishedBundleArtifactsBySourceId = Effect.fn(
	'published-bundle-artifacts-repo.listPublishedBundleArtifactsBySourceId',
)(function* (db: D1Database, userId: string, sourceId: string) {
	const result = yield* d1(
		'published-bundle-artifacts-repo.listPublishedBundleArtifactsBySourceId',
		() =>
			db
				.prepare(
					`SELECT * FROM published_bundle_artifacts
			WHERE user_id = ? AND source_id = ?
			ORDER BY updated_at DESC, created_at DESC`,
				)
				.bind(userId, sourceId)
				.all<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map(mapRow)
})

export type PublishedBundleArtifactProvenanceRow = {
	artifactKind: string
	artifactName: string | null
	entryPoint: string
	builtIn: PublishedBundleArtifactBuiltIn | null
	builtContextName: string | null
	bundleSha256: string | null
}

/** Build origin and module hash of each artifact stored for one commit. */
export const listPublishedBundleArtifactProvenance = Effect.fn(
	'published-bundle-artifacts-repo.listPublishedBundleArtifactProvenance',
)(function* (
	db: D1Database,
	input: { userId: string; sourceId: string; publishedCommit: string },
): Effect.fn.Return<Array<PublishedBundleArtifactProvenanceRow>, unknown> {
	const result = yield* d1(
		'published-bundle-artifacts-repo.listPublishedBundleArtifactProvenance',
		() =>
			db
				.prepare(
					`SELECT artifact_kind, artifact_name, entry_point, built_in,
				built_context_name, bundle_sha256
			FROM published_bundle_artifacts
			WHERE user_id = ? AND source_id = ? AND published_commit = ?
			ORDER BY artifact_kind, artifact_name, entry_point`,
				)
				.bind(input.userId, input.sourceId, input.publishedCommit)
				.all<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map((row) => ({
		artifactKind: String(row['artifact_kind']),
		artifactName:
			row['artifact_name'] == null ? null : String(row['artifact_name']),
		entryPoint: String(row['entry_point']),
		builtIn: toBuiltIn(row['built_in']),
		builtContextName:
			typeof row['built_context_name'] === 'string'
				? row['built_context_name']
				: null,
		bundleSha256:
			typeof row['bundle_sha256'] === 'string' ? row['bundle_sha256'] : null,
	}))
})

export function isPublishedBundleArtifactIdentityConflict(error: unknown) {
	return errorCauseChainIncludes(
		error,
		(message) =>
			/idx_published_bundle_artifacts_(source_)?identity/i.test(message) ||
			/unique constraint failed:.*published_bundle_artifacts/i.test(message),
	)
}

export const insertPublishedBundleArtifactRow = Effect.fn(
	'published-bundle-artifacts-repo.insertPublishedBundleArtifactRow',
)(function* (db: D1Database, input: PublishedBundleArtifactUpsertInput) {
	const now = DateTime.formatIso(yield* DateTime.now)
	const id = crypto.randomUUID()
	yield* d1(
		'published-bundle-artifacts-repo.insertPublishedBundleArtifactRow',
		() => prepareUnguardedInsert(db, input, id, now).run(),
	).pipe(Effect.mapError(outboundCause))
	return id
})

/**
 * Insert an identity row only while `entity_sources.published_commit` still
 * matches the write. Zero changes means the live commit moved — treat as a
 * stale write and leave the identity table alone.
 */
const insertPublishedBundleArtifactRowForLiveCommit = Effect.fn(
	'published-bundle-artifacts-repo.insertPublishedBundleArtifactRowForLiveCommit',
)(function* (db: D1Database, input: PublishedBundleArtifactUpsertInput) {
	const now = DateTime.formatIso(yield* DateTime.now)
	const id = crypto.randomUUID()
	const result = yield* d1(
		'published-bundle-artifacts-repo.insertPublishedBundleArtifactRowForLiveCommit',
		() => prepareGuardedInsert(db, input, id, now).run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0 ? id : null
})

function publishedCommitFromRow(
	row: Record<string, unknown> | null | undefined,
) {
	const commit = row?.['published_commit']
	return typeof commit === 'string' && commit.length > 0 ? commit : null
}

const getLivePublishedCommit = Effect.fn(
	'published-bundle-artifacts-repo.getLivePublishedCommit',
)(function* (db: D1Database, input: { userId: string; sourceId: string }) {
	const row = yield* d1(
		'published-bundle-artifacts-repo.getLivePublishedCommit',
		() =>
			db
				.prepare(
					`SELECT published_commit FROM entity_sources
				WHERE id = ? AND user_id = ?
				${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(input.sourceId, input.userId)
				.first<Record<string, unknown>>(),
	).pipe(
		// Tests and callers without entity_sources keep last-write-wins.
		Effect.orElseSucceed(() => null),
	)
	return publishedCommitFromRow(row)
})

/**
 * Batch form of {@link getLivePublishedCommit}. One (or a few chunked)
 * SELECT(s) for many source ids owned by `userId`. Missing sources map to
 * `null` (same as the single-row helper when no live row matches).
 */
const listLivePublishedCommitsBySourceIds = Effect.fn(
	'published-bundle-artifacts-repo.listLivePublishedCommitsBySourceIds',
)(function* (
	db: D1Database,
	input: { userId: string; sourceIds: ReadonlyArray<string> },
): Effect.fn.Return<Map<string, string | null>, unknown> {
	const uniqueIds = [...new Set(input.sourceIds)]
	const found = new Map<string, string | null>()
	if (uniqueIds.length === 0) return found
	for (const idChunk of chunkArray(uniqueIds, maxD1BoundParameters - 1)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const result = yield* d1(
			'published-bundle-artifacts-repo.listLivePublishedCommitsBySourceIds',
			() =>
				db
					.prepare(
						`SELECT id, published_commit FROM entity_sources
					WHERE user_id = ? AND id IN (${placeholders})
					${andLiveDeletedAtSql()}`,
					)
					.bind(input.userId, ...idChunk)
					.all<Record<string, unknown>>(),
		).pipe(Effect.mapError(outboundCause), Effect.result)
		if (Result.isFailure(result)) {
			// Fixture / local DBs without entity_sources: same last-write-wins as
			// getLivePublishedCommit. Any other read failure (including an empty
			// first chunk then a later chunk timeout) must not look like "no live
			// commit" or the planner plans unguarded writes.
			if (
				found.size === 0 &&
				errorCauseChainIncludes(result.failure, (message) =>
					/no such table:\s*entity_sources/i.test(message),
				)
			) {
				return found
			}
			return yield* Effect.fail(result.failure)
		}
		for (const row of result.success.results ?? []) {
			found.set(String(row['id']), publishedCommitFromRow(row))
		}
	}
	return found
})

/** Cap write statements per `db.batch` (same order as usage rollup upserts). */
const publishedBundleArtifactUpsertBatchSize = 50

function prepareUnguardedInsert(
	db: D1Database,
	input: PublishedBundleArtifactUpsertInput,
	id: string,
	now: string,
) {
	return db
		.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, artifact_name,
				entry_point, kv_key, dependencies_json, built_in, built_context_name,
				bundle_sha256, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			input.userId,
			input.sourceId,
			input.publishedCommit,
			input.artifactKind,
			input.artifactName,
			input.entryPoint,
			input.kvKey,
			input.dependenciesJson,
			input.builtIn ?? null,
			input.builtContextName ?? null,
			input.bundleSha256 ?? null,
			now,
			now,
		)
}

function prepareGuardedInsert(
	db: D1Database,
	input: PublishedBundleArtifactUpsertInput,
	id: string,
	now: string,
) {
	return db
		.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, artifact_name,
				entry_point, kv_key, dependencies_json, built_in, built_context_name,
				bundle_sha256, created_at, updated_at
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			WHERE EXISTS (
				SELECT 1 FROM entity_sources
				WHERE id = ?
					AND user_id = ?
					AND published_commit = ?
					${andLiveDeletedAtSql()}
			)`,
		)
		.bind(
			id,
			input.userId,
			input.sourceId,
			input.publishedCommit,
			input.artifactKind,
			input.artifactName,
			input.entryPoint,
			input.kvKey,
			input.dependenciesJson,
			input.builtIn ?? null,
			input.builtContextName ?? null,
			input.bundleSha256 ?? null,
			now,
			now,
			input.sourceId,
			input.userId,
			input.publishedCommit,
		)
}

function prepareUnguardedUpdate(
	db: D1Database,
	input: { id: string } & PublishedBundleArtifactUpsertInput,
	now: string,
) {
	return db
		.prepare(
			`UPDATE published_bundle_artifacts
			SET user_id = ?, source_id = ?, published_commit = ?, artifact_kind = ?,
				artifact_name = ?, entry_point = ?, kv_key = ?, dependencies_json = ?,
				built_in = ?, built_context_name = ?, bundle_sha256 = ?,
				updated_at = ?
			WHERE id = ?`,
		)
		.bind(
			input.userId,
			input.sourceId,
			input.publishedCommit,
			input.artifactKind,
			input.artifactName,
			input.entryPoint,
			input.kvKey,
			input.dependenciesJson,
			input.builtIn ?? null,
			input.builtContextName ?? null,
			input.bundleSha256 ?? null,
			now,
			input.id,
		)
}

function prepareGuardedUpdate(
	db: D1Database,
	input: { id: string } & PublishedBundleArtifactUpsertInput,
	now: string,
) {
	return db
		.prepare(
			`UPDATE published_bundle_artifacts
			SET user_id = ?, source_id = ?, published_commit = ?, artifact_kind = ?,
				artifact_name = ?, entry_point = ?, kv_key = ?, dependencies_json = ?,
				built_in = ?, built_context_name = ?, bundle_sha256 = ?,
				updated_at = ?
			WHERE id = ?
				AND EXISTS (
					SELECT 1 FROM entity_sources
					WHERE id = ?
						AND user_id = ?
						AND published_commit = ?
						${andLiveDeletedAtSql()}
				)`,
		)
		.bind(
			input.userId,
			input.sourceId,
			input.publishedCommit,
			input.artifactKind,
			input.artifactName,
			input.entryPoint,
			input.kvKey,
			input.dependenciesJson,
			input.builtIn ?? null,
			input.builtContextName ?? null,
			input.bundleSha256 ?? null,
			now,
			input.id,
			input.sourceId,
			input.userId,
			input.publishedCommit,
		)
}

/**
 * Write one identity row. Isolated rebuilds, overlapping publishes, and
 * hydration can race the same (kind, name, entry) after a source publish
 * already succeeded; a UNIQUE on that index updates the winner instead of
 * aborting later importable-module targets. A persist whose commit is no
 * longer `entity_sources.published_commit` leaves the live identity alone,
 * and both INSERT and UPDATE are gated on the live commit so a concurrent
 * publish cannot be overwritten by a stale rebuild.
 */
export const upsertPublishedBundleArtifactRow = Effect.fn(
	'published-bundle-artifacts-repo.upsertPublishedBundleArtifactRow',
)(function* (db: D1Database, input: PublishedBundleArtifactUpsertInput) {
	const identity = {
		userId: input.userId,
		sourceId: input.sourceId,
		artifactKind: input.artifactKind,
		artifactName: input.artifactName,
		entryPoint: input.entryPoint,
	}
	const existing = yield* getPublishedBundleArtifactByIdentity(db, identity)
	const liveCommit = yield* getLivePublishedCommit(db, input)
	if (liveCommit != null && liveCommit !== input.publishedCommit) {
		return existing?.id ?? null
	}
	const written = yield* Effect.gen(function* () {
		if (existing) {
			if (liveCommit == null) {
				// No readable entity_sources row (test fixtures): last-write-wins.
				yield* updatePublishedBundleArtifactRow(db, {
					id: existing.id,
					...input,
				})
			} else {
				// Atomic live-commit guard: a concurrent publish that advances
				// entity_sources between the stale check and this write must not
				// retarget the identity row to an older commit.
				yield* updatePublishedBundleArtifactRowForLiveCommit(db, {
					id: existing.id,
					...input,
				})
			}
			return existing.id
		}
		if (liveCommit == null) {
			// No readable entity_sources row (test fixtures): last-write-wins.
			return yield* insertPublishedBundleArtifactRow(db, input)
		}
		// Atomic live-commit guard on INSERT: a concurrent publish that advances
		// entity_sources between the stale check and this write must not create
		// an identity row stamped with the older commit.
		return yield* insertPublishedBundleArtifactRowForLiveCommit(db, input)
	}).pipe(Effect.result)
	if (Result.isSuccess(written)) return written.success
	const error = written.failure
	if (!isPublishedBundleArtifactIdentityConflict(error)) {
		return yield* Effect.fail(error)
	}
	const raced = yield* getPublishedBundleArtifactByIdentity(db, identity)
	if (!raced) {
		return yield* Effect.fail(error)
	}
	const liveAfterRace = yield* getLivePublishedCommit(db, input)
	if (liveAfterRace != null && liveAfterRace !== input.publishedCommit) {
		return raced.id
	}
	if (liveAfterRace == null) {
		const updated = yield* updatePublishedBundleArtifactRow(db, {
			id: raced.id,
			...input,
		})
		if (!updated) {
			return yield* Effect.fail(error)
		}
		return raced.id
	}
	const updated = yield* updatePublishedBundleArtifactRowForLiveCommit(db, {
		id: raced.id,
		...input,
	})
	if (!updated) {
		// Commit moved under us — leave the live identity alone.
		return raced.id
	}
	return raced.id
})

type BatchedUpsertPlanEntry = {
	inputIndex: number
	input: PublishedBundleArtifactUpsertInput
	id: string
	kind: 'insert' | 'update'
	guarded: boolean
}

/**
 * Batch form of {@link upsertPublishedBundleArtifactRow}. One live-commit
 * read per distinct `(userId, sourceId)`, one batched identity read, then
 * chunked `db.batch` writes. Preserves the single-row guarantees: stale
 * commits leave the identity alone, INSERT/UPDATE stay EXISTS-gated when a
 * live commit is known, UNIQUE races resolve to updating the winner, and
 * `liveCommit == null` stays last-write-wins. Returns ids in input order
 * (`null` when a gated insert refused to create a stale row).
 */
export const upsertPublishedBundleArtifactRows = Effect.fn(
	'published-bundle-artifacts-repo.upsertPublishedBundleArtifactRows',
)(function* (
	db: D1Database,
	inputs: ReadonlyArray<PublishedBundleArtifactUpsertInput>,
): Effect.fn.Return<Array<string | null>, unknown> {
	if (inputs.length === 0) return []
	if (inputs.length === 1) {
		const only = inputs[0]
		if (!only) return []
		return [yield* upsertPublishedBundleArtifactRow(db, only)]
	}

	// Last write wins for duplicate identities in one batch (same as sequential
	// upserts). Keep the last input index so results align with callers.
	const uniqueByKey = new Map<
		string,
		{ input: PublishedBundleArtifactUpsertInput; inputIndex: number }
	>()
	for (const [inputIndex, input] of inputs.entries()) {
		uniqueByKey.set(
			publishedBundleArtifactIdentityKey({
				sourceId: input.sourceId,
				artifactKind: input.artifactKind,
				artifactName: input.artifactName,
				entryPoint: input.entryPoint,
			}),
			{ input, inputIndex },
		)
	}
	const uniqueEntries = [...uniqueByKey.values()]

	const results: Array<string | null> = inputs.map(() => null)

	// Prefetch live commits per user (rebuild chunks are single-user).
	const sourceIdsByUser = new Map<string, Array<string>>()
	for (const { input } of uniqueEntries) {
		const list = sourceIdsByUser.get(input.userId) ?? []
		list.push(input.sourceId)
		sourceIdsByUser.set(input.userId, list)
	}
	const liveByUserAndSource = new Map<string, string | null>()
	for (const [userId, sourceIds] of sourceIdsByUser) {
		const liveBySource = yield* listLivePublishedCommitsBySourceIds(db, {
			userId,
			sourceIds,
		})
		for (const sourceId of new Set(sourceIds)) {
			liveByUserAndSource.set(
				`${userId}\0${sourceId}`,
				liveBySource.get(sourceId) ?? null,
			)
		}
	}

	// Prefetch identities per user.
	const identitiesByUser = new Map<
		string,
		Array<PublishedBundleArtifactIdentity>
	>()
	for (const { input } of uniqueEntries) {
		const list = identitiesByUser.get(input.userId) ?? []
		list.push({
			sourceId: input.sourceId,
			artifactKind: input.artifactKind,
			artifactName: input.artifactName,
			entryPoint: input.entryPoint,
		})
		identitiesByUser.set(input.userId, list)
	}
	const existingByUserAndKey = new Map<string, PublishedBundleArtifactRecord>()
	for (const [userId, identities] of identitiesByUser) {
		const found = yield* listPublishedBundleArtifactsByIdentities(db, {
			userId,
			identities,
		})
		for (const [key, row] of found) {
			existingByUserAndKey.set(`${userId}\0${key}`, row)
		}
	}

	const now = DateTime.formatIso(yield* DateTime.now)
	const plan: Array<BatchedUpsertPlanEntry> = []
	for (const { input, inputIndex } of uniqueEntries) {
		const identityKey = publishedBundleArtifactIdentityKey({
			sourceId: input.sourceId,
			artifactKind: input.artifactKind,
			artifactName: input.artifactName,
			entryPoint: input.entryPoint,
		})
		const existing = existingByUserAndKey.get(`${input.userId}\0${identityKey}`)
		const liveCommit =
			liveByUserAndSource.get(`${input.userId}\0${input.sourceId}`) ?? null
		if (liveCommit != null && liveCommit !== input.publishedCommit) {
			results[inputIndex] = existing?.id ?? null
			continue
		}
		if (existing) {
			plan.push({
				inputIndex,
				input,
				id: existing.id,
				kind: 'update',
				guarded: liveCommit != null,
			})
			results[inputIndex] = existing.id
			continue
		}
		const id = crypto.randomUUID()
		plan.push({
			inputIndex,
			input,
			id,
			kind: 'insert',
			guarded: liveCommit != null,
		})
		// Tentative; gated insert may refuse (changes === 0).
		results[inputIndex] = id
	}

	if (plan.length === 0) {
		return fillDuplicateIdentityResults(inputs, results, uniqueByKey)
	}

	const written = yield* runPublishedBundleArtifactUpsertPlan(
		db,
		plan,
		now,
		results,
	).pipe(Effect.result)
	if (Result.isFailure(written)) {
		if (!isPublishedBundleArtifactIdentityConflict(written.failure)) {
			return yield* Effect.fail(written.failure)
		}
		// D1 batches are transactional: one UNIQUE race rolls back the chunk.
		// Fall back to the single-row path (which recovers races) for the
		// planned writes only — stale skips already have results.
		for (const entry of plan) {
			results[entry.inputIndex] = yield* upsertPublishedBundleArtifactRow(
				db,
				entry.input,
			)
		}
	}

	return fillDuplicateIdentityResults(inputs, results, uniqueByKey)
})

function fillDuplicateIdentityResults(
	inputs: ReadonlyArray<PublishedBundleArtifactUpsertInput>,
	results: Array<string | null>,
	uniqueByKey: Map<
		string,
		{ input: PublishedBundleArtifactUpsertInput; inputIndex: number }
	>,
) {
	for (const [inputIndex, input] of inputs.entries()) {
		if (results[inputIndex] != null) continue
		const winner = uniqueByKey.get(
			publishedBundleArtifactIdentityKey({
				sourceId: input.sourceId,
				artifactKind: input.artifactKind,
				artifactName: input.artifactName,
				entryPoint: input.entryPoint,
			}),
		)
		if (!winner || winner.inputIndex === inputIndex) continue
		results[inputIndex] = results[winner.inputIndex] ?? null
	}
	return results
}

const runPublishedBundleArtifactUpsertPlan = Effect.fn(
	'published-bundle-artifacts-repo.runPublishedBundleArtifactUpsertPlan',
)(function* (
	db: D1Database,
	plan: ReadonlyArray<BatchedUpsertPlanEntry>,
	now: string,
	results: Array<string | null>,
) {
	for (const planChunk of chunkArray(
		[...plan],
		publishedBundleArtifactUpsertBatchSize,
	)) {
		const statements = planChunk.map((entry) => {
			if (entry.kind === 'update') {
				const updateInput = { id: entry.id, ...entry.input }
				return entry.guarded
					? prepareGuardedUpdate(db, updateInput, now)
					: prepareUnguardedUpdate(db, updateInput, now)
			}
			return entry.guarded
				? prepareGuardedInsert(db, entry.input, entry.id, now)
				: prepareUnguardedInsert(db, entry.input, entry.id, now)
		})
		const batchResults = yield* d1(
			'published-bundle-artifacts-repo.runPublishedBundleArtifactUpsertPlan',
			() => db.batch(statements),
		).pipe(Effect.mapError(outboundCause))
		for (const [index, entry] of planChunk.entries()) {
			if (entry.kind !== 'insert' || !entry.guarded) continue
			const batchResult = batchResults[index] as
				| { meta?: { changes?: number } }
				| undefined
			if ((batchResult?.meta?.changes ?? 0) <= 0) {
				results[entry.inputIndex] = null
			}
		}
	}
})

/**
 * Update an identity row only while `entity_sources.published_commit` still
 * matches the write. Callers only use this when a live commit is already
 * known; fixtures without `entity_sources` take the unguarded path via
 * `liveCommit == null` in `upsertPublishedBundleArtifactRow`. Failures
 * propagate — never fall back to an unguarded UPDATE.
 */
const updatePublishedBundleArtifactRowForLiveCommit = Effect.fn(
	'published-bundle-artifacts-repo.updatePublishedBundleArtifactRowForLiveCommit',
)(function* (
	db: D1Database,
	input: { id: string } & PublishedBundleArtifactUpsertInput,
) {
	const now = DateTime.formatIso(yield* DateTime.now)
	const result = yield* d1(
		'published-bundle-artifacts-repo.updatePublishedBundleArtifactRowForLiveCommit',
		() => prepareGuardedUpdate(db, input, now).run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

export const updatePublishedBundleArtifactRow = Effect.fn(
	'published-bundle-artifacts-repo.updatePublishedBundleArtifactRow',
)(function* (
	db: D1Database,
	input: { id: string } & PublishedBundleArtifactUpsertInput,
) {
	const now = DateTime.formatIso(yield* DateTime.now)
	const result = yield* d1(
		'published-bundle-artifacts-repo.updatePublishedBundleArtifactRow',
		() => prepareUnguardedUpdate(db, input, now).run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

export const deletePublishedBundleArtifactRowsBySourceId = Effect.fn(
	'published-bundle-artifacts-repo.deletePublishedBundleArtifactRowsBySourceId',
)(function* (db: D1Database, userId: string, sourceId: string) {
	const result = yield* d1(
		'published-bundle-artifacts-repo.deletePublishedBundleArtifactRowsBySourceId',
		() =>
			db
				.prepare(
					`DELETE FROM published_bundle_artifacts WHERE user_id = ? AND source_id = ?`,
				)
				.bind(userId, sourceId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})
