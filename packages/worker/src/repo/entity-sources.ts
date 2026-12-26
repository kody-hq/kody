import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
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
		publish_attempt_seq: Number(row['publish_attempt_seq'] ?? 0),
		published_attempt: Number(row['published_attempt'] ?? 0),
		...(row['assets_manifest_digest']
			? { assets_manifest_digest: row['assets_manifest_digest'] }
			: {}),
		...(row['pending_assets_digest'] != null
			? { pending_assets_digest: row['pending_assets_digest'] }
			: {}),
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

/**
 * The org transfer that republished a row's `published_commit` artifacts, or
 * null when none did. Both sides are found by primary key. Reading it in the
 * row's own statement keeps the two consistent and saves readers a round trip.
 */
const artifactTransferIdSelect = `(SELECT publication.transfer_id
	FROM committed_org_transfer_artifact_publications publication
	WHERE publication.source_id = entity_sources.id
		AND publication.published_commit = entity_sources.published_commit
) AS artifact_transfer_id`

/** {@link mapEntitySourceRow} for rows selected with {@link artifactTransferIdSelect}. */
function mapEntitySourceRowWithArtifactPublication(
	row: Record<string, unknown>,
): EntitySourceRow {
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
	return source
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
			`SELECT entity_sources.*, ${artifactTransferIdSelect} FROM entity_sources WHERE id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(id)
		.first<Record<string, unknown>>()
	return result ? mapEntitySourceRowWithArtifactPublication(result) : null
}

export async function listEntitySourcesByIds(
	db: D1Database,
	ids: ReadonlyArray<string>,
	options?: { includeArtifactPublication: boolean },
): Promise<Array<EntitySourceRow>> {
	if (ids.length === 0) return []
	const uniqueIds = [...new Set(ids)]
	const sources: Array<EntitySourceRow> = []
	const columns = options?.includeArtifactPublication
		? `entity_sources.*, ${artifactTransferIdSelect}`
		: '*'
	for (const idChunk of chunkArray(uniqueIds, maxD1BoundParameters)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const { results } = await db
			.prepare(
				`SELECT ${columns} FROM entity_sources WHERE id IN (${placeholders})${andLiveDeletedAtSql()}`,
			)
			.bind(...idChunk)
			.all<Record<string, unknown>>()
		for (const row of results ?? []) {
			sources.push(mapEntitySourceRowWithArtifactPublication(row))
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

/**
 * {@link listEntitySourcesByIdsForUser} with each row's artifact publication
 * (`includeArtifactPublication` of {@link listEntitySourcesByIds}), in one
 * read whatever the number of ids. The ids travel as one JSON parameter, so
 * D1's bound parameter cap does not apply. Each row and its publication are
 * found by primary key.
 */
export async function listEntitySourcesWithArtifactPublicationForUser(
	db: D1Database,
	input: {
		userId: string
		ids: ReadonlyArray<string>
	},
): Promise<Array<EntitySourceRow>> {
	const uniqueIds = [...new Set(input.ids)]
	if (uniqueIds.length === 0) return []
	const { results } = await db
		.prepare(
			`SELECT entity_sources.*,
			        (SELECT publication.transfer_id
			         FROM committed_org_transfer_artifact_publications publication
			         WHERE publication.source_id = entity_sources.id
			           AND publication.published_commit = entity_sources.published_commit
			        ) AS artifact_transfer_id
			 FROM entity_sources
			 WHERE entity_sources.id IN (SELECT value FROM json_each(?))${andLiveDeletedAtSql('entity_sources')}`,
		)
		.bind(JSON.stringify(uniqueIds))
		.all<Record<string, unknown>>()
	return (results ?? []).flatMap((row) => {
		const source = mapEntitySourceRow(row)
		if (source.user_id !== input.userId) return []
		source.artifactPublication = {
			publishedCommit: source.published_commit,
			transferId:
				row.artifact_transfer_id == null
					? null
					: String(row.artifact_transfer_id),
		}
		return [source]
	})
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
		assetsDigest?: string | null
		expectedCommit: string | null
		publishedCommit: string
		manifestPath: string
		sourceRoot: string
		externalCheckUntil?: string | null
	},
): Promise<boolean> {
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
				SET pending_assets_digest = COALESCE(?, assets_manifest_digest), published_commit = ?, manifest_path = ?, source_root = ?,
					external_check_until = CASE WHEN ? THEN ? ELSE external_check_until END,
					published_attempt = ?, updated_at = ?
				WHERE id = ? AND user_id = ? AND published_commit IS ?
					AND published_attempt < ? AND publish_attempt_seq = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				input.assetsDigest ?? null,
				input.publishedCommit,
				input.manifestPath,
				input.sourceRoot,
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
		previousAssetsDigest?: string | null
		previousServedAssetsDigest: string | null
		previousServingCommit: string | null
		previousHeldCommit: string | null
		previousCommit: string | null
		manifestPath: string
		sourceRoot: string
		externalCheckUntil: string | null
	},
): Promise<boolean> {
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
			SET pending_assets_digest = ?, published_commit = ?, serving_commit = ?, held_commit = ?,
				assets_manifest_digest = ?, manifest_path = ?, source_root = ?,
				external_check_until = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND published_attempt = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				input.previousAssetsDigest ?? null,
				input.previousCommit,
				input.previousServingCommit,
				input.previousHeldCommit,
				input.previousServedAssetsDigest,
				input.manifestPath,
				input.sourceRoot,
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
		expectedServingCommit?: string
		expectedPublishedAttempt?: number
	},
): Promise<string | null> {
	const row = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
			SET pending_assets_digest = assets_manifest_digest, published_commit = COALESCE(held_commit, serving_commit), updated_at = ?
			WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
				AND COALESCE(held_commit, serving_commit) IS NOT NULL
				AND serving_commit IS NOT published_commit
				AND held_commit IS NOT published_commit
				AND (? IS NULL OR (serving_commit = ? AND held_commit IS NULL))
				AND (? IS NULL OR published_attempt = ?)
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
		expectedServingCommit?: string | null
	},
	alsoWrite: ReadonlyArray<D1PreparedStatement> = [],
	thenWrite: ReadonlyArray<D1PreparedStatement> = [],
): Promise<boolean> {
	const advance = db
		.prepare(
			`UPDATE entity_sources
			SET assets_manifest_digest = NULLIF(COALESCE(pending_assets_digest, assets_manifest_digest), ''), pending_assets_digest = NULL, serving_commit = ?, held_commit = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
				${input.expectedServingCommit === undefined ? '' : 'AND serving_commit IS ?'}`,
		)
		.bind(
			input.commit,
			null,
			new Date().toISOString(),
			input.id,
			input.userId,
			input.commit,
			...(input.expectedServingCommit === undefined
				? []
				: [input.expectedServingCommit]),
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
	input: { id: string; userId: OwnerId; commit: string; fingerprint?: string },
): Promise<boolean> {
	const result = await runD1WithRetry(() =>
		db
			.prepare(
				`UPDATE entity_sources
				SET held_commit = ?, updated_at = ?
				WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
					AND serving_commit IS NOT published_commit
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
		REPO_SESSION_BLOBS?: R2Bucket
		APP_DB: D1Database
		BUNDLE_ARTIFACTS_KV?: KVNamespace
	} & Partial<RepoSessionIndexEnv>,
	input: {
		id: string
		userId: OwnerId
	},
): Promise<boolean> {
	const bucket = env.REPO_SESSION_BLOBS
	const source = bucket ? await getEntitySourceById(env.APP_DB, input.id) : null
	const kv = env.BUNDLE_ARTIFACTS_KV
	if (kv && typeof kv.list === 'function') {
		const claimed = await env.APP_DB.prepare(
			`UPDATE entity_sources SET deleting_at = COALESCE(deleting_at, CURRENT_TIMESTAMP)
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
			.bind(input.id, input.userId)
			.run()
		if (!claimed.meta.changes) return false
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
	if (
		bucket &&
		source?.entity_kind === 'package' &&
		source.user_id === input.userId
	) {
		const prefix = 'package-assets/v1/' + source.entity_id + '/'
		for (;;) {
			const page = await withDeadline(
				{ label: 'package_assets.list', timeoutMs: outboundTimeoutMs.r2 },
				() => bucket.list({ prefix }),
			)
			if (page.objects.length)
				await withDeadline(
					{ label: 'package_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
					() => bucket.delete(page.objects.map((item) => item.key)),
				)
			if (!page.truncated) break
		}
	}
	const result = await env.APP_DB.prepare(
		`DELETE FROM entity_sources WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
	)
		.bind(input.id, input.userId)
		.run()
	return (result.meta.changes ?? 0) > 0
}
