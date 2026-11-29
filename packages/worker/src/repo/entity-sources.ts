// effect-edge: memoizeReadPerRequest callback requires Promise
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { memoizeReadPerRequest } from '#worker/request-context.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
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

function mapEntitySourceRow(row: Record<string, unknown>): EntitySourceRow {
	const userId = String(row['user_id']) as OwnerId
	const parsed = entitySourceRowSchema.parse({
		id: String(row['id']),
		user_id: userId,
		entity_kind: String(row['entity_kind']),
		entity_id: String(row['entity_id']),
		repo_id: String(row['repo_id']),
		published_commit:
			row['published_commit'] == null ? null : String(row['published_commit']),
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

export const insertEntitySource = Effect.fn('repo.insertEntitySource')(
	function* (db: D1Database, row: EntitySourceRow) {
		yield* d1('repo.entitySources.insert', () =>
			db
				.prepare(
					`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, published_commit, indexed_commit,
				manifest_path, source_root, last_external_check_at, external_check_until,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
				.run(),
		).pipe(Effect.mapError(outboundCause))
	},
)

export const getEntitySourceById = Effect.fn('repo.getEntitySourceById')(
	function* (db: D1Database, id: string) {
		return yield* legacy('request-context.memoizeReadPerRequest', () =>
			memoizeReadPerRequest({
				key: `entity-source:${id}`,
				load: () => runEdge(readEntitySourceById(db, id)),
			}),
		)
	},
)

/**
 * Reads the row from D1 every time. For a check that must see a write made
 * by another request after this one started, where
 * {@link getEntitySourceById} would return the row this request already read.
 */
export const readEntitySourceById = Effect.fn('repo.readEntitySourceById')(
	function* (db: D1Database, id: string) {
		const result = yield* d1('repo.entitySources.readById', () =>
			db
				.prepare(
					`SELECT * FROM entity_sources WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(id)
				.first<Record<string, unknown>>(),
		).pipe(Effect.mapError(outboundCause))
		return result ? mapEntitySourceRow(result) : null
	},
)

export const listEntitySourcesByIds = Effect.fn('repo.listEntitySourcesByIds')(
	function* (db: D1Database, ids: ReadonlyArray<string>) {
		if (ids.length === 0) return []
		const uniqueIds = [...new Set(ids)]
		const sources: Array<EntitySourceRow> = []
		for (const idChunk of chunkArray(uniqueIds, maxD1BoundParameters)) {
			const placeholders = idChunk.map(() => '?').join(', ')
			const { results } = yield* d1('repo.entitySources.listByIds', () =>
				db
					.prepare(
						`SELECT * FROM entity_sources WHERE id IN (${placeholders})${andLiveDeletedAtSql()}`,
					)
					.bind(...idChunk)
					.all<Record<string, unknown>>(),
			).pipe(Effect.mapError(outboundCause))
			for (const row of results ?? []) {
				sources.push(mapEntitySourceRow(row))
			}
		}
		return sources
	},
)

export const getEntitySourceByIdForUser = Effect.fn(
	'repo.getEntitySourceByIdForUser',
)(function* (
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
	},
) {
	const result = yield* d1('repo.entitySources.getByIdForUser', () =>
		db
			.prepare(
				`SELECT * FROM entity_sources WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.id, input.userId)
			.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return result ? mapEntitySourceRow(result) : null
})

/**
 * Batch form of {@link getEntitySourceByIdForUser}: same user_id and
 * deleted_at filters, chunked IN lists for D1 bound-parameter limits.
 */
export const listEntitySourcesByIdsForUser = Effect.fn(
	'repo.listEntitySourcesByIdsForUser',
)(function* (
	db: D1Database,
	input: {
		userId: OwnerId
		ids: ReadonlyArray<string>
	},
) {
	if (input.ids.length === 0) return []
	const uniqueIds = [...new Set(input.ids)]
	const sources: Array<EntitySourceRow> = []
	for (const idChunk of chunkArray(uniqueIds, maxD1BoundParameters - 1)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const { results } = yield* d1('repo.entitySources.listByIdsForUser', () =>
			db
				.prepare(
					`SELECT * FROM entity_sources WHERE user_id = ? AND id IN (${placeholders})${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId, ...idChunk)
				.all<Record<string, unknown>>(),
		).pipe(Effect.mapError(outboundCause))
		for (const row of results ?? []) {
			sources.push(mapEntitySourceRow(row))
		}
	}
	return sources
})

export const getEntitySourceByEntity = Effect.fn(
	'repo.getEntitySourceByEntity',
)(function* (
	db: D1Database,
	input: {
		userId: OwnerId
		entityKind: EntityKind
		entityId: string
	},
) {
	const result = yield* d1('repo.entitySources.getByEntity', () =>
		db
			.prepare(
				`SELECT * FROM entity_sources
			WHERE user_id = ? AND entity_kind = ? AND entity_id = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(input.userId, input.entityKind, input.entityId)
			.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return result ? mapEntitySourceRow(result) : null
})

export const getEntitySourceByRepoId = Effect.fn(
	'repo.getEntitySourceByRepoId',
)(function* (db: D1Database, repoId: string) {
	const result = yield* d1('repo.entitySources.getByRepoId', () =>
		db
			.prepare(
				`SELECT * FROM entity_sources WHERE repo_id = ? ${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(repoId)
			.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return result ? mapEntitySourceRow(result) : null
})

export const listEntitySourcesByUser = Effect.fn(
	'repo.listEntitySourcesByUser',
)(function* (db: D1Database, userId: OwnerId) {
	const { results } = yield* d1('repo.entitySources.listByUser', () =>
		db
			.prepare(
				`SELECT * FROM entity_sources
			WHERE user_id = ?${andLiveDeletedAtSql()}
			ORDER BY updated_at DESC, created_at DESC`,
			)
			.bind(userId)
			.all<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return (results ?? []).map(mapEntitySourceRow)
})

export const updateEntitySource = Effect.fn('repo.updateEntitySource')(
	function* (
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
			externalCheckFailedCommit?: string | null
			externalCheckFailedAt?: string | null
			entityKind?: EntityKind
			entityId?: string
		},
	) {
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
		if (input.manifestPath !== undefined)
			add('manifest_path', input.manifestPath)
		if (input.sourceRoot !== undefined) add('source_root', input.sourceRoot)
		if (input.lastExternalCheckAt !== undefined) {
			add('last_external_check_at', input.lastExternalCheckAt)
		}
		if (input.externalCheckUntil !== undefined) {
			add('external_check_until', input.externalCheckUntil)
		}
		if (input.externalCheckFailedCommit !== undefined) {
			add('external_check_failed_commit', input.externalCheckFailedCommit)
		}
		if (input.externalCheckFailedAt !== undefined) {
			add('external_check_failed_at', input.externalCheckFailedAt)
		}
		add('updated_at', DateTime.formatIso(yield* DateTime.now))
		const result = yield* legacy('d1-retry.runD1WithRetry', () =>
			runD1WithRetry(() =>
				db
					.prepare(
						`UPDATE entity_sources
			SET ${assignments.join(', ')}
			WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(...values, input.id, input.userId)
					.run(),
			),
		)
		return (result.meta.changes ?? 0) > 0
	},
)

export const revertEntitySourcePublishedCommitTo = Effect.fn(
	'repo.revertEntitySourcePublishedCommitTo',
)(function* (
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		failedCommit: string
		previousCommit: string | null
		manifestPath: string
		sourceRoot: string
		externalCheckUntil: string | null
	},
) {
	const updatedAt = DateTime.formatIso(yield* DateTime.now)
	const result = yield* legacy('d1-retry.runD1WithRetry', () =>
		runD1WithRetry(() =>
			db
				.prepare(
					`UPDATE entity_sources
			SET published_commit = ?, manifest_path = ?, source_root = ?,
				external_check_until = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.previousCommit,
					input.manifestPath,
					input.sourceRoot,
					input.externalCheckUntil,
					updatedAt,
					input.id,
					input.userId,
					input.failedCommit,
				)
				.run(),
		),
	)
	return (result.meta.changes ?? 0) > 0
})

/**
 * Roll back a failed publish to the most recent built commit. An earlier
 * publish may have moved the published pointer without finishing its build.
 * Choose the rollback target from the built pointers in the same write.
 */
export const revertEntitySourcePublishedCommit = Effect.fn(
	'repo.revertEntitySourcePublishedCommit',
)(function* (
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		failedCommit: string
	},
) {
	const updatedAt = DateTime.formatIso(yield* DateTime.now)
	const row = yield* legacy('d1-retry.runD1WithRetry', () =>
		runD1WithRetry(() =>
			db
				.prepare(
					`UPDATE entity_sources
			SET published_commit = COALESCE(held_commit, serving_commit), updated_at = ?
			WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
				AND COALESCE(held_commit, serving_commit) IS NOT NULL
				AND serving_commit IS NOT published_commit
				AND held_commit IS NOT published_commit
			RETURNING published_commit`,
				)
				.bind(updatedAt, input.id, input.userId, input.failedCommit)
				.first<{ published_commit: string }>(),
		),
	)
	return row?.published_commit ?? null
})

/**
 * Compare-and-set the serving pointer to `commit` once every artifact target
 * for it is saved. Succeeds only while `commit` is still the published
 * commit, so a stale rebuild cannot move serving to a superseded commit.
 * `alsoWrite` statements run in the same D1 transaction, before the pointer
 * moves; `thenWrite` statements run in it right after. Publish and rebuild code advance through `advanceServingCommit`
 * (package-capabilities), which carries an app's public approval forward.
 */
export const advanceEntitySourceServingCommit = Effect.fn(
	'repo.advanceEntitySourceServingCommit',
)(function* (
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		commit: string
	},
	alsoWrite: ReadonlyArray<D1PreparedStatement> = [],
	thenWrite: ReadonlyArray<D1PreparedStatement> = [],
) {
	const updatedAt = DateTime.formatIso(yield* DateTime.now)
	const advance = db
		.prepare(
			`UPDATE entity_sources
			SET serving_commit = ?, held_commit = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.commit, null, updatedAt, input.id, input.userId, input.commit)
	if (alsoWrite.length === 0 && thenWrite.length === 0) {
		const result = yield* legacy('d1-retry.runD1WithRetry', () =>
			runD1WithRetry(() => advance.run()),
		)
		return (result.meta.changes ?? 0) > 0
	}
	const results = yield* legacy('d1-retry.runD1WithRetry', () =>
		runD1WithRetry(() => db.batch([...alsoWrite, advance, ...thenWrite])),
	)
	return (results[alsoWrite.length]?.meta.changes ?? 0) > 0
})

/**
 * Record that `commit` (still the published commit) is built but waits for
 * capability approval, leaving `serving_commit` where it is.
 */
export const holdEntitySourceCommit = Effect.fn('repo.holdEntitySourceCommit')(
	function* (
		db: D1Database,
		input: { id: string; userId: OwnerId; commit: string },
	) {
		const updatedAt = DateTime.formatIso(yield* DateTime.now)
		// The guard re-checks what the hold decision read, so an approval or a
		// visibility change that lands while the decision runs is never lost.
		const result = yield* legacy('d1-retry.runD1WithRetry', () =>
			runD1WithRetry(() =>
				db
					.prepare(
						`UPDATE entity_sources
				SET held_commit = ?, updated_at = ?
				WHERE id = ? AND user_id = ? AND published_commit = ?${andLiveDeletedAtSql()}
					AND EXISTS (
						SELECT 1 FROM saved_packages AS package
						WHERE package.source_id = entity_sources.id
							AND package.is_internet_visible = 1${andLiveDeletedAtSql('package')}
					)
					AND NOT EXISTS (
						SELECT 1 FROM saved_packages AS package
						JOIN package_capability_approvals AS approval
							ON approval.package_id = package.id
							AND approval.owner_user_id = entity_sources.user_id
						WHERE package.source_id = entity_sources.id
							AND approval.published_commit = entity_sources.published_commit
					)`,
					)
					.bind(input.commit, updatedAt, input.id, input.userId, input.commit)
					.run(),
			),
		)
		return (result.meta.changes ?? 0) > 0
	},
)

export const upsertEntitySource = Effect.fn('repo.upsertEntitySource')(
	function* (db: D1Database, row: EntitySourceRow) {
		const existing = yield* getEntitySourceByEntity(db, {
			userId: row.user_id,
			entityKind: row.entity_kind,
			entityId: row.entity_id,
		})
		if (existing) {
			yield* updateEntitySource(db, {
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
		yield* insertEntitySource(db, row)
	},
)

export const externalReconcileGraceMs = 60 * 60 * 1000

export const markEntitySourcePendingExternalReconcile = Effect.fn(
	'repo.markEntitySourcePendingExternalReconcile',
)(function* (
	db: D1Database,
	input: {
		id: string
		userId: OwnerId
		tokenExpiresAt: string
	},
) {
	const checkUntil = new Date(
		new Date(input.tokenExpiresAt).getTime() + externalReconcileGraceMs,
	).toISOString()
	const updatedAt = DateTime.formatIso(yield* DateTime.now)
	const result = yield* legacy('d1-retry.runD1WithRetry', () =>
		runD1WithRetry(() =>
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
		),
	)
	return (result.meta.changes ?? 0) > 0
})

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

export const listEntitySourcesForExternalReconcile = Effect.fn(
	'repo.listEntitySourcesForExternalReconcile',
)(function* (
	db: D1Database,
	input: {
		before: string
		limit: number
		after?: ExternalReconcileCursor
		includeAll?: boolean
	},
) {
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
	const { results } = yield* d1(
		'repo.entitySources.listForExternalReconcile',
		() =>
			db
				.prepare(
					`SELECT * FROM entity_sources
			WHERE entity_kind = 'package'
				${pendingClause}
				${afterClause}${andLiveDeletedAtSql()}
			ORDER BY COALESCE(last_external_check_at, created_at) ASC, id ASC
			LIMIT ?`,
				)
				.bind(...bindings)
				.all<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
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
})

export const deleteEntitySource = Effect.fn('repo.deleteEntitySource')(
	function* (
		env: { APP_DB: D1Database } & Partial<RepoSessionIndexEnv>,
		input: {
			id: string
			userId: OwnerId
		},
	) {
		if (repoSessionIndexNamespace(env as RepoSessionIndexEnv)) {
			yield* legacy('repo.deleteRepoSessionsBySourceForUser', () =>
				deleteRepoSessionsBySourceForUser(env as RepoSessionIndexEnv, {
					userId: input.userId,
					sourceId: input.id,
				}),
			)
		}
		const result = yield* d1('repo.entitySources.delete', () =>
			env.APP_DB.prepare(
				`DELETE FROM entity_sources WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(input.id, input.userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (result.meta.changes ?? 0) > 0
	},
)
