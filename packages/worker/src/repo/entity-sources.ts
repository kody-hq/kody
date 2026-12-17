import { memoizeReadPerRequest } from '#worker/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import {
	deletePublishedSourceSnapshotsForSource,
	deleteUnreferencedPublishedBundlesForSource,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	repoSessionIndexNamespace,
	type RepoSessionIndexEnv,
} from './repo-session-index-client.ts'
import { deleteRepoSessionsBySourceForUser } from './repo-sessions.ts'
import {
	type EntityKind,
	type EntitySourceRow,
	entitySourceRowSchema,
} from './types.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/** Parse a D1 entity-source row into the schema-validated domain record. */
export function mapEntitySourceRow(
	row: Record<string, unknown>,
): EntitySourceRow {
	const userId = String(row['user_id']) as OwnerId
	const parsed = entitySourceRowSchema.parse({
		id: String(row['id']),
		user_id: userId,
		entity_kind: String(row['entity_kind']),
		entity_id: String(row['entity_id']),
		repo_id: String(row['repo_id']),
		published_commit:
			row['published_commit'] == null ? null : String(row['published_commit']),
		package_asset_releases:
			typeof row['package_asset_releases'] === 'string'
				? row['package_asset_releases']
				: null,
		publish_attempt_seq: Number(row['publish_attempt_seq'] ?? 0),
		published_attempt: Number(row['published_attempt'] ?? 0),
		serving_commit:
			row['serving_commit'] == null ? null : String(row['serving_commit']),
		held_commit: row['held_commit'] == null ? null : String(row['held_commit']),
		indexed_commit:
			row['indexed_commit'] == null ? null : String(row['indexed_commit']),
		manifest_path: String(row['manifest_path']),
		source_root: String(row['source_root']),
		last_external_check_at:
			row['last_external_check_at'] == null
				? null
				: String(row['last_external_check_at']),
		external_check_until:
			row['external_check_until'] == null
				? null
				: String(row['external_check_until']),
		created_at: String(row['created_at']),
		updated_at: String(row['updated_at']),
	})
	return { ...parsed, user_id: userId }
}

export async function insertEntitySource(
	db: D1Database,
	row: EntitySourceRow,
	options?: { requiresExplicitFirstPublish?: boolean },
): Promise<void> {
	const explicitFirstPublish = options?.requiresExplicitFirstPublish === true
	await db
		.prepare(
			`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, published_commit, indexed_commit,
				manifest_path, source_root, last_external_check_at, external_check_until,
				created_at, updated_at${explicitFirstPublish ? ', requires_explicit_first_publish' : ''}
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${explicitFirstPublish ? ', 1' : ''})`,
		)
		.bind(
			row.id,
			row.user_id,
			row.entity_kind,
			row.entity_id,
			row.repo_id,
			row.published_commit,
			row.indexed_commit,
			row.manifest_path,
			row.source_root,
			row.last_external_check_at,
			row.external_check_until,
			row.created_at,
			row.updated_at,
		)
		.run()
}

export async function getEntitySourceById(
	db: D1Database,
	id: string,
): Promise<EntitySourceRow | null> {
	return await memoizeReadPerRequest({
		key: `entity-source:${id}`,
		load: () => readEntitySourceById(db, id),
	})
}

/**
 * Reads the row from D1 every time. For a check that must see a write made
 * by another request after this one started, where
 * {@link getEntitySourceById} would return the row this request already read.
 */
export async function readEntitySourceById(
	db: D1Database,
	id: string,
): Promise<EntitySourceRow | null> {
	const result = await db
		.prepare(
			`SELECT * FROM entity_sources WHERE id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(id)
		.first<Record<string, unknown>>()
	return result ? mapEntitySourceRow(result) : null
}

export async function listEntitySourcesByIds(
	db: D1Database,
	ids: ReadonlyArray<string>,
	options?: { includeArtifactPublication: boolean },
): Promise<Array<EntitySourceRow>> {
	if (ids.length === 0) return []
	const uniqueIds = [...new Set(ids)]
	const sources: Array<EntitySourceRow> = []
	const publicationSelect = options?.includeArtifactPublication
		? ', publication.transfer_id AS artifact_transfer_id'
		: ''
	const publicationJoin = options?.includeArtifactPublication
		? `LEFT JOIN committed_org_transfer_artifact_publications publication
			ON publication.source_id = entity_sources.id
			AND publication.published_commit = entity_sources.published_commit`
		: ''
	for (const idChunk of chunkArray(uniqueIds, maxD1BoundParameters)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const { results } = await db
			.prepare(
				options?.includeArtifactPublication
					? `SELECT entity_sources.*${publicationSelect} FROM entity_sources
						${publicationJoin} WHERE entity_sources.id IN (${placeholders})${andLiveDeletedAtSql('entity_sources')}`
					: `SELECT * FROM entity_sources WHERE id IN (${placeholders})${andLiveDeletedAtSql()}`,
			)
			.bind(...idChunk)
			.all<Record<string, unknown>>()
		for (const row of results ?? []) {
			const source = mapEntitySourceRow(row)
			if ('artifact_transfer_id' in row) {
				source.artifactPublication = {
					publishedCommit: source.published_commit,
					transferId:
						row.artifact_transfer_id == null
							? null
							: String(row.artifact_transfer_id),
				}
			}
			sources.push(source)
		}
	}
	return sources
}

export async function getEntitySourceByIdForUser(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
	},
): Promise<EntitySourceRow | null> {
	const result = await db
		.prepare(
			`SELECT * FROM entity_sources WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.id, input.userId)
		.first<Record<string, unknown>>()
	return result ? mapEntitySourceRow(result) : null
}

/**
 * Batch form of {@link getEntitySourceByIdForUser}: same user_id and
 * deleted_at filters, chunked IN lists for D1 bound-parameter limits.
 */
export async function listEntitySourcesByIdsForUser(
	db: D1Database,
	input: {
		userId: OwnerId
		ids: ReadonlyArray<string>
	},
): Promise<Array<EntitySourceRow>> {
	if (input.ids.length === 0) return []
	const uniqueIds = [...new Set(input.ids)]
	const sources: Array<EntitySourceRow> = []
	for (const idChunk of chunkArray(uniqueIds, maxD1BoundParameters - 1)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const { results } = await db
			.prepare(
				`SELECT * FROM entity_sources WHERE user_id = ? AND id IN (${placeholders})${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, ...idChunk)
			.all<Record<string, unknown>>()
		for (const row of results ?? []) {
			sources.push(mapEntitySourceRow(row))
		}
	}
	return sources
}

export async function getEntitySourceByEntity(
	db: D1Database,
	input: {
		userId: OwnerId
		entityKind: EntityKind
		entityId: string
	},
): Promise<EntitySourceRow | null> {
	const result = await db
		.prepare(
			`SELECT * FROM entity_sources
			WHERE user_id = ? AND entity_kind = ? AND entity_id = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(input.userId, input.entityKind, input.entityId)
		.first<Record<string, unknown>>()
	return result ? mapEntitySourceRow(result) : null
}

export async function getEntitySourceByRepoId(
	db: D1Database,
	repoId: string,
): Promise<EntitySourceRow | null> {
	const result = await db
		.prepare(
			`SELECT * FROM entity_sources WHERE repo_id = ? ${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(repoId)
		.first<Record<string, unknown>>()
	return result ? mapEntitySourceRow(result) : null
}

export async function listEntitySourcesByUser(
	db: D1Database,
	userId: OwnerId,
): Promise<Array<EntitySourceRow>> {
	const { results } = await db
		.prepare(
			`SELECT * FROM entity_sources
			WHERE user_id = ?${andLiveDeletedAtSql()}
			ORDER BY updated_at DESC, created_at DESC`,
		)
		.bind(userId)
		.all<Record<string, unknown>>()
	return (results ?? []).map(mapEntitySourceRow)
}

export async function updateEntitySource(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		repoId?: string
		publishedCommit?: string | null
		indexedCommit?: string | null
		manifestPath?: string
		sourceRoot?: string
		lastExternalCheckAt?: string | null
		externalCheckUntil?: string | null
		/** Clear the horizon only while it still holds this observed value. */
		clearExternalCheckUntilIf?: string
		externalCheckFailedCommit?: string | null
		externalCheckFailedAt?: string | null
		entityKind?: EntityKind
		entityId?: string
	},
): Promise<boolean> {
	const assignments: Array<string> = []
	const values: Array<unknown> = []
	const add = (column: string, value: unknown) => {
		assignments.push(`${column} = ?`)
		values.push(value)
	}
	if (input.repoId !== undefined) add('repo_id', input.repoId)
	if (input.entityKind !== undefined) add('entity_kind', input.entityKind)
	if (input.entityId !== undefined) add('entity_id', input.entityId)
	if (input.publishedCommit !== undefined) {
		add('published_commit', input.publishedCommit)
	}
	if (input.indexedCommit !== undefined)
		add('indexed_commit', input.indexedCommit)
	if (input.manifestPath !== undefined) add('manifest_path', input.manifestPath)
	if (input.sourceRoot !== undefined) add('source_root', input.sourceRoot)
	if (input.lastExternalCheckAt !== undefined) {
		add('last_external_check_at', input.lastExternalCheckAt)
	}
	if (input.externalCheckUntil !== undefined) {
		add('external_check_until', input.externalCheckUntil)
	} else if (input.clearExternalCheckUntilIf !== undefined) {
		assignments.push(
			'external_check_until = CASE WHEN external_check_until = ? THEN NULL ELSE external_check_until END',
		)
		values.push(input.clearExternalCheckUntilIf)
	}
	if (input.externalCheckFailedCommit !== undefined) {
		add('external_check_failed_commit', input.externalCheckFailedCommit)
	}
	if (input.externalCheckFailedAt !== undefined) {
		add('external_check_failed_at', input.externalCheckFailedAt)
	}
	add('updated_at', new Date().toISOString())
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
			SET ${assignments.join(', ')}
			WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(...values, input.id, input.userId)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
}

export async function claimEntitySourcePublishAttempt(
	db: D1Database,
	input: { id: string; userId: OwnerId },
): Promise<number | null> {
	const row = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
				SET publish_attempt_seq = publish_attempt_seq + 1
				WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}
				RETURNING publish_attempt_seq`,
			)
			.bind(input.id, input.userId)
			.first<{ publish_attempt_seq: number }>(),
	)
	return row ? Number(row.publish_attempt_seq) : null
}

/**
 * Move the pointer from the expected commit for the latest claimed attempt.
 * Record that attempt even when the commit is unchanged.
 */
export async function moveEntitySourcePublishedCommit(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		attempt: number
		expectedCommit: string | null
		publishedCommit: string
		assetManifest?: string | null
		manifestPath: string
		sourceRoot: string
		externalCheckUntil?: string | null
	},
): Promise<boolean> {
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
				SET published_commit = ?, manifest_path = ?, source_root = ?,
					package_asset_releases = CASE
						WHEN package_asset_releases IS NULL AND ? IS NULL THEN NULL
						ELSE json_set(COALESCE(package_asset_releases, '{}'), '$.published',
							CASE WHEN ? IS NULL THEN NULL ELSE json_object('commit', ?, 'hash', ?) END,
							'$.serving', json_extract(package_asset_releases, '$.serving')) END,
					external_check_until = CASE WHEN ? THEN ? ELSE external_check_until END,
					published_attempt = ?, updated_at = ?
				WHERE id = ? AND user_id = ? AND published_commit IS ?
					AND published_attempt < ? AND publish_attempt_seq = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				input.publishedCommit,
				input.manifestPath,
				input.sourceRoot,
				input.assetManifest ?? null,
				input.assetManifest ?? null,
				input.publishedCommit,
				input.assetManifest ?? null,
				input.externalCheckUntil !== undefined ? 1 : 0,
				input.externalCheckUntil ?? null,
				input.attempt,
				new Date().toISOString(),
				input.id,
				input.userId,
				input.expectedCommit,
				input.attempt,
				input.attempt,
			)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
}

/** Restore the prior pointer if this attempt still owns its last move. */
export async function revertEntitySourcePublishedCommitTo(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		attempt: number
		previousCommit: string | null
		previousAssetManifest?: string | null
		manifestPath: string
		sourceRoot: string
		externalCheckUntil: string | null
	},
): Promise<boolean> {
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
			SET published_commit = ?, manifest_path = ?, source_root = ?,
				package_asset_releases = CASE WHEN package_asset_releases IS NOT NULL
					THEN json_set(package_asset_releases, '$.published',
						CASE WHEN ? IS NULL THEN NULL ELSE json_object('commit', ?, 'hash', ?) END)
					ELSE NULL END,
				external_check_until = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND published_attempt = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				input.previousCommit,
				input.manifestPath,
				input.sourceRoot,
				input.previousAssetManifest ?? null,
				input.previousCommit,
				input.previousAssetManifest ?? null,
				input.externalCheckUntil,
				new Date().toISOString(),
				input.id,
				input.userId,
				input.attempt,
			)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
}

/**
 * Roll back a failed publish to the most recent built commit. An earlier
 * publish may have moved the published pointer without finishing its build.
 * Choose the rollback target from the built pointers in the same write.
 */
export async function revertEntitySourcePublishedCommit(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		failedCommit: string
		expectedAssetManifest?: string
		expectedServingCommit?: string
		expectedPublishedAttempt?: number
	},
): Promise<string | null> {
	const row = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
			SET published_commit = COALESCE(held_commit, serving_commit), updated_at = ?,
				package_asset_releases = CASE WHEN package_asset_releases IS NOT NULL
					THEN json_set(package_asset_releases, '$.published',
						CASE WHEN held_commit IS NOT NULL THEN json_extract(package_asset_releases, '$.held')
						ELSE json_extract(package_asset_releases, '$.serving') END)
					ELSE NULL END
			WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
				AND COALESCE(held_commit, serving_commit) IS NOT NULL
				AND (serving_commit IS NOT published_commit OR
					json_extract(package_asset_releases, '$.serving') IS NOT json_extract(package_asset_releases, '$.published'))
				AND (held_commit IS NOT published_commit OR
					json_extract(package_asset_releases, '$.held') IS NOT json_extract(package_asset_releases, '$.published'))
				AND (? IS NULL OR (serving_commit = ? AND held_commit IS NULL))
				AND (? IS NULL OR published_attempt = ?)
				AND (? IS NULL OR json_extract(package_asset_releases, '$.published.hash') = ?)
			RETURNING published_commit`,
			)
			.bind(
				new Date().toISOString(),
				input.id,
				input.userId,
				input.failedCommit,
				input.expectedServingCommit ?? null,
				input.expectedServingCommit ?? null,
				input.expectedPublishedAttempt ?? null,
				input.expectedPublishedAttempt ?? null,
				input.expectedAssetManifest ?? null,
				input.expectedAssetManifest ?? null,
			)
			.first<{ published_commit: string }>(),
	)
	return row?.published_commit ?? null
}

/**
 * Compare-and-set the serving pointer to `commit` once every artifact target
 * for it is saved. Succeeds only while `commit` is still the published
 * commit, so a stale rebuild cannot move serving to a superseded commit.
 * `alsoWrite` statements run in the same D1 transaction, before the pointer
 * moves; `thenWrite` statements run in it right after. Publish and rebuild code advance through `advanceServingCommit`
 * (package-capabilities), which carries an app's public approval forward.
 */
export async function advanceEntitySourceServingCommit(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		commit: string
		expectedAssetManifest?: string
	},
	alsoWrite: ReadonlyArray<D1PreparedStatement> = [],
	thenWrite: ReadonlyArray<D1PreparedStatement> = [],
): Promise<boolean> {
	const advance = db
		.prepare(
			`UPDATE entity_sources
			SET serving_commit = ?, held_commit = ?, updated_at = ?
				, package_asset_releases = CASE WHEN package_asset_releases IS NOT NULL
					THEN json_set(package_asset_releases,
						'$.history', json(COALESCE((
							SELECT json_group_array(json(value)) FROM (
								SELECT value FROM (SELECT value, key + 1 AS ordinal FROM json_each(
									COALESCE(json_extract(package_asset_releases, '$.history'), '[]'))
								UNION ALL SELECT json_extract(package_asset_releases, '$.serving'), 0
								WHERE json_type(package_asset_releases, '$.serving') = 'object'
								)
								WHERE value IS NOT json_extract(package_asset_releases, '$.published')
								GROUP BY value ORDER BY MIN(ordinal) LIMIT 4
							)), '[]')),
						'$.serving', json_extract(package_asset_releases, '$.published'),
						'$.held', NULL)
					ELSE NULL END
			WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
				AND (? IS NULL OR json_extract(package_asset_releases, '$.published.hash') = ?)`,
		)
		.bind(
			input.commit,
			null,
			new Date().toISOString(),
			input.id,
			input.userId,
			input.commit,
			input.expectedAssetManifest ?? null,
			input.expectedAssetManifest ?? null,
		)
	if (alsoWrite.length === 0 && thenWrite.length === 0) {
		const result = await runD1WithRetry(() => advance.run())
		return (result.meta.changes ?? 0) > 0
	}
	const results = await runD1WithRetry(() =>
		db.batch([...alsoWrite, advance, ...thenWrite]),
	)
	return (results[alsoWrite.length]?.meta.changes ?? 0) > 0
}

/**
 * Record that `commit` (still the published commit) is built but waits for
 * capability approval, leaving `serving_commit` where it is.
 */
export async function holdEntitySourceCommit(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		commit: string
		fingerprint?: string
		expectedAssetManifest?: string
	},
): Promise<boolean> {
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
				SET held_commit = ?, updated_at = ?,
					package_asset_releases = CASE WHEN package_asset_releases IS NOT NULL
						THEN json_set(package_asset_releases, '$.held', json_extract(package_asset_releases, '$.published'))
						ELSE NULL END
				WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
					AND (? IS NULL OR json_extract(package_asset_releases, '$.published.hash') = ?)
					AND (serving_commit IS NOT published_commit OR
						json_extract(package_asset_releases, '$.serving') IS NOT json_extract(package_asset_releases, '$.published'))
					AND EXISTS (
						SELECT 1 FROM saved_packages AS package
						WHERE package.source_id = entity_sources.id
							AND package.is_internet_visible = 1${andLiveDeletedAtSql('package')}
							AND (? IS NULL OR ? IS NOT (
								SELECT approval.fingerprint
								FROM package_capability_approvals AS approval
								WHERE approval.package_id = package.id
									AND approval.owner_user_id = entity_sources.user_id
									AND approval.published_commit = entity_sources.published_commit
								ORDER BY approval.approved_at DESC LIMIT 1
							))
					)`,
			)
			.bind(
				input.commit,
				new Date().toISOString(),
				input.id,
				input.userId,
				input.commit,
				input.expectedAssetManifest ?? null,
				input.expectedAssetManifest ?? null,
				input.fingerprint ?? null,
				input.fingerprint ?? null,
			)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
}

export async function upsertEntitySource(
	db: D1Database,
	row: EntitySourceRow,
): Promise<void> {
	const existing = await getEntitySourceByEntity(db, {
		userId: row.user_id,
		entityKind: row.entity_kind,
		entityId: row.entity_id,
	})
	if (existing) {
		await updateEntitySource(db, {
			id: existing.id,
			userId: row.user_id,
			repoId: row.repo_id,
			publishedCommit: row.published_commit,
			indexedCommit: row.indexed_commit,
			manifestPath: row.manifest_path,
			sourceRoot: row.source_root,
		})
		return
	}
	await insertEntitySource(db, row)
}

export const externalReconcileGraceMs = 60 * 60 * 1000

export async function markEntitySourcePendingExternalReconcile(
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		tokenExpiresAt: string
	},
): Promise<boolean> {
	const checkUntil = new Date(
		new Date(input.tokenExpiresAt).getTime() + externalReconcileGraceMs,
	).toISOString()
	const updatedAt = new Date().toISOString()
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
				SET external_check_until = CASE
						WHEN external_check_until IS NULL OR external_check_until < ?
							THEN ?
						ELSE external_check_until
					END,
					updated_at = ?
				WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(checkUntil, checkUntil, updatedAt, input.id, input.userId)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
}

/**
 * Keyset cursor over the reconcile ordering used by
 * {@link listEntitySourcesForExternalReconcile}: the coalesced
 * `last_external_check_at`/`created_at` value of the last row in the previous
 * batch, with the row id as a tie-breaker.
 */
export type ExternalReconcileCursor = {
	staleOrderedAt: string
	id: string
}

/** A reconcile candidate plus the last external HEAD whose checks failed. */
export type ExternalReconcileSourceRow = EntitySourceRow & {
	external_check_failed_commit: string | null
	external_check_failed_at: string | null
}

export async function listEntitySourcesForExternalReconcile(
	db: D1Database,
	input: {
		before: string
		limit: number
		after?: ExternalReconcileCursor
		includeAll?: boolean
	},
): Promise<Array<ExternalReconcileSourceRow>> {
	// The `after` keyset lets callers page strictly forward within one pass
	// even when a row's `last_external_check_at` write fails and the row would
	// otherwise stay at the head of the stale ordering.
	const afterClause = input.after
		? `AND (
				COALESCE(last_external_check_at, created_at) > ?
				OR (COALESCE(last_external_check_at, created_at) = ? AND id > ?)
			)`
		: ''
	const pendingClause = input.includeAll
		? ''
		: `AND external_check_until IS NOT NULL
				AND (last_external_check_at IS NULL OR last_external_check_at < ?)`
	const bindings: Array<string | number> = input.includeAll
		? []
		: [input.before]
	if (input.after) {
		bindings.push(
			input.after.staleOrderedAt,
			input.after.staleOrderedAt,
			input.after.id,
		)
	}
	bindings.push(input.limit)
	const { results } = await db
		.prepare(
			`SELECT * FROM entity_sources
			WHERE entity_kind = 'package'
				AND (published_commit IS NOT NULL OR requires_explicit_first_publish = 0)
				${pendingClause}
				${afterClause}${andLiveDeletedAtSql()}
			ORDER BY COALESCE(last_external_check_at, created_at) ASC, id ASC
			LIMIT ?`,
		)
		.bind(...bindings)
		.all<Record<string, unknown>>()
	return (results ?? []).map((row) => ({
		...mapEntitySourceRow(row),
		external_check_failed_commit:
			row['external_check_failed_commit'] == null
				? null
				: String(row['external_check_failed_commit']),
		external_check_failed_at:
			row['external_check_failed_at'] == null
				? null
				: String(row['external_check_failed_at']),
	}))
}

export async function deleteEntitySource(
	env: {
		APP_DB: D1Database
		BUNDLE_ARTIFACTS_KV?: KVNamespace
		REPO_SESSION_BLOBS?: R2Bucket
	} & Partial<RepoSessionIndexEnv>,
	input: {
		id: string
		userId: OwnerId
	},
): Promise<boolean> {
	const kv = env.BUNDLE_ARTIFACTS_KV
	const hasKv = kv && typeof kv.list === 'function'
	if (hasKv || env.REPO_SESSION_BLOBS) {
		const claimed = await env.APP_DB.prepare(
			`UPDATE entity_sources SET deleting_at = COALESCE(deleting_at, CURRENT_TIMESTAMP)
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()} RETURNING entity_id, entity_kind`,
		)
			.bind(input.id, input.userId)
			.first<{ entity_id: string; entity_kind: EntityKind }>()
		if (!claimed) return false
		if (env.REPO_SESSION_BLOBS && claimed.entity_kind === 'package') {
			const { deletePackageAssets } =
				await import('#worker/package-runtime/package-app-asset-store.ts')
			await deletePackageAssets(env.REPO_SESSION_BLOBS, claimed.entity_id)
		}
	}
	if (hasKv) {
		await deletePublishedSourceSnapshotsForSource(env.APP_DB, kv, input.id)
		const { results } = await env.APP_DB.prepare(
			`SELECT kv_key FROM published_bundle_artifacts WHERE source_id = ?`,
		)
			.bind(input.id)
			.all<{ kv_key: string }>()
		const { results: transferBundles } = await env.APP_DB.prepare(
			`SELECT kv_key FROM org_transfer_published_bundle_keys WHERE source_id = ?`,
		)
			.bind(input.id)
			.all<{ kv_key: string }>()
		await deleteUnreferencedPublishedBundlesForSource({
			kv,
			sourceId: input.id,
			referencedKeys: (results ?? []).map((row) => row.kv_key),
			transferKeys: transferBundles.map((row) => row.kv_key),
		})
	}
	if (repoSessionIndexNamespace(env as RepoSessionIndexEnv)) {
		await deleteRepoSessionsBySourceForUser(env as RepoSessionIndexEnv, {
			userId: input.userId,
			sourceId: input.id,
		})
	}
	const result = await env.APP_DB.prepare(
		`DELETE FROM entity_sources WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
	)
		.bind(input.id, input.userId)
		.run()
	return (result.meta.changes ?? 0) > 0
}
