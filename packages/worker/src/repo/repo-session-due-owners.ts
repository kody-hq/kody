import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

export const repoSessionDueOwnerBatchSize = 25
export const repoSessionDueOwnerFailureDelayMs = 5 * 60 * 1000

export type RepoSessionDueOwner = {
	userId: OwnerId
	dueAt: string
}

/** Workers-unit D1 does not apply SQL migrations; production deploy does. */
const ensureRepoSessionDueOwnersSchema = Effect.fn(
	'repo-session-due-owners.ensureRepoSessionDueOwnersSchema',
)(function* (db: D1Database): Effect.fn.Return<void, unknown> {
	yield* d1(
		'repo-session-due-owners.ensureRepoSessionDueOwnersSchema.table',
		() =>
			db
				.prepare(
					`CREATE TABLE IF NOT EXISTS repo_session_due_owners (
				user_id TEXT PRIMARY KEY NOT NULL,
				due_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	yield* d1(
		'repo-session-due-owners.ensureRepoSessionDueOwnersSchema.index',
		() =>
			db
				.prepare(
					`CREATE INDEX IF NOT EXISTS idx_repo_session_due_owners_due_at
			ON repo_session_due_owners(due_at, user_id)`,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const replaceRepoSessionDueOwner = Effect.fn(
	'repo-session-due-owners.replaceRepoSessionDueOwner',
)(function* (input: {
	db: D1Database
	userId: string
	dueAt: string | null
	now?: Date
}): Effect.fn.Return<void, unknown> {
	yield* ensureRepoSessionDueOwnersSchema(input.db)
	if (input.dueAt == null) {
		yield* d1('repo-session-due-owners.replaceRepoSessionDueOwner.delete', () =>
			input.db
				.prepare(`DELETE FROM repo_session_due_owners WHERE user_id = ?`)
				.bind(input.userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return
	}
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* d1('repo-session-due-owners.replaceRepoSessionDueOwner.upsert', () =>
		input.db
			.prepare(
				`INSERT INTO repo_session_due_owners (user_id, due_at, updated_at)
			VALUES (?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET
				due_at = excluded.due_at,
				updated_at = excluded.updated_at`,
			)
			.bind(input.userId, input.dueAt, now.toISOString())
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const listDueRepoSessionOwners = Effect.fn(
	'repo-session-due-owners.listDueRepoSessionOwners',
)(function* (input: {
	db: D1Database
	now?: Date
	limit?: number
}): Effect.fn.Return<Array<RepoSessionDueOwner>, unknown> {
	yield* ensureRepoSessionDueOwnersSchema(input.db)
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const rows = yield* d1(
		'repo-session-due-owners.listDueRepoSessionOwners',
		() =>
			input.db
				.prepare(
					`SELECT user_id, due_at
			FROM repo_session_due_owners
			WHERE due_at <= ?
			ORDER BY due_at ASC, user_id ASC
			LIMIT ?`,
				)
				.bind(now.toISOString(), input.limit ?? repoSessionDueOwnerBatchSize)
				.all<{ user_id: OwnerId; due_at: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({
		userId: row.user_id,
		dueAt: row.due_at,
	}))
})

export const listRepoSessionDueOwnersPage = Effect.fn(
	'repo-session-due-owners.listRepoSessionDueOwnersPage',
)(function* (input: {
	db: D1Database
	afterUserId?: string
	limit?: number
}): Effect.fn.Return<Array<RepoSessionDueOwner>, unknown> {
	yield* ensureRepoSessionDueOwnersSchema(input.db)
	const rows = yield* d1(
		'repo-session-due-owners.listRepoSessionDueOwnersPage',
		() =>
			input.db
				.prepare(
					`SELECT user_id, due_at
			FROM repo_session_due_owners
			WHERE user_id > ?
			ORDER BY user_id ASC
			LIMIT ?`,
				)
				.bind(
					input.afterUserId ?? '',
					input.limit ?? repoSessionDueOwnerBatchSize,
				)
				.all<{ user_id: OwnerId; due_at: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({
		userId: row.user_id,
		dueAt: row.due_at,
	}))
})

export const deferRepoSessionDueOwner = Effect.fn(
	'repo-session-due-owners.deferRepoSessionDueOwner',
)(function* (input: {
	db: D1Database
	userId: string
	error: unknown
	now?: Date
}): Effect.fn.Return<void, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* ensureRepoSessionDueOwnersSchema(input.db)
	yield* d1('repo-session-due-owners.deferRepoSessionDueOwner', () =>
		input.db
			.prepare(
				`UPDATE repo_session_due_owners
			SET due_at = ?, updated_at = ?
			WHERE user_id = ?`,
			)
			.bind(
				new Date(
					now.getTime() + repoSessionDueOwnerFailureDelayMs,
				).toISOString(),
				now.toISOString(),
				input.userId,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	console.warn(
		JSON.stringify({
			message: 'repo session due-owner deferred',
			userId: input.userId,
			error: getErrorMessage(input.error),
		}),
	)
})
