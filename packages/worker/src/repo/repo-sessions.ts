import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { repoSessionStorageBucketId } from '#worker/storage-buckets/service.ts'
import {
	repoSessionIndexRpc,
	type RepoSessionIndexEnv,
} from './repo-session-index-client.ts'
import type { RepoSessionRow } from './types.ts'

export type RepoSessionCatalogEnv = RepoSessionIndexEnv

const catalogIo = <A>(operation: string, work: () => PromiseLike<A>) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

export const insertRepoSession = Effect.fn('repo-sessions.insertRepoSession')(
	function* (env: RepoSessionCatalogEnv, row: RepoSessionRow) {
		yield* catalogIo('RepoSessionIndex.insertSession', () =>
			repoSessionIndexRpc({ env, userId: row.user_id }).insertSession({
				ownerId: row.user_id,
				row,
			}),
		)
	},
)

export const getRepoSessionById = Effect.fn('repo-sessions.getRepoSessionById')(
	function* (
		env: RepoSessionCatalogEnv,
		input: {
			userId: OwnerId
			sessionId: string
		},
	) {
		return yield* catalogIo('RepoSessionIndex.getSessionById', () =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).getSessionById({
				ownerId: input.userId,
				sessionId: input.sessionId,
			}),
		)
	},
)

export const getActiveRepoSessionByConversation = Effect.fn(
	'repo-sessions.getActiveRepoSessionByConversation',
)(function* (
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		conversationId: string
	},
) {
	return yield* catalogIo('RepoSessionIndex.getActiveByConversation', () =>
		repoSessionIndexRpc({
			env,
			userId: input.userId,
		}).getActiveByConversation({
			ownerId: input.userId,
			conversationId: input.conversationId,
		}),
	)
})

export const listRepoSessionsBySource = Effect.fn(
	'repo-sessions.listRepoSessionsBySource',
)(function* (
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sourceId: string
	},
) {
	return yield* catalogIo('RepoSessionIndex.listBySource', () =>
		repoSessionIndexRpc({
			env,
			userId: input.userId,
		}).listBySource({
			ownerId: input.userId,
			sourceId: input.sourceId,
		}),
	)
})

export const deleteRepoSessionsBySourceForUser = Effect.fn(
	'repo-sessions.deleteRepoSessionsBySourceForUser',
)(function* (
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sourceId: string
	},
) {
	const sessions = yield* listRepoSessionsBySource(env, input)
	if (sessions.length > 0) {
		const placeholders = sessions.map(() => '?').join(', ')
		yield* catalogIo('D1.deleteRepoSessionStorageBuckets', () =>
			env.APP_DB.prepare(
				`DELETE FROM user_storage_buckets
			WHERE user_id = ?
				AND kind = 'repo_session'
				AND storage_id IN (${placeholders})${andLiveDeletedAtSql()}`,
			)
				.bind(
					input.userId,
					...sessions.map((session) => repoSessionStorageBucketId(session.id)),
				)
				.run(),
		)
	}
	return yield* catalogIo('RepoSessionIndex.deleteBySource', () =>
		repoSessionIndexRpc({
			env,
			userId: input.userId,
		}).deleteBySource({
			ownerId: input.userId,
			sourceId: input.sourceId,
		}),
	)
})

export const listRepoSessionsByUser = Effect.fn(
	'repo-sessions.listRepoSessionsByUser',
)(function* (env: RepoSessionCatalogEnv, userId: OwnerId) {
	return yield* catalogIo('RepoSessionIndex.listByUser', () =>
		repoSessionIndexRpc({
			env,
			userId,
		}).listByUser({ ownerId: userId }),
	)
})

export const updateRepoSession = Effect.fn('repo-sessions.updateRepoSession')(
	function* (
		env: RepoSessionCatalogEnv,
		input: {
			id: string
			userId: OwnerId
			sessionBranch?: string | null
			sourceBranch?: string
			baseCommit?: string
			sourceRoot?: string
			conversationId?: string | null
			status?: RepoSessionRow['status']
			expiresAt?: string | null
			lastCheckpointAt?: string | null
			lastCheckpointCommit?: string | null
			lastCheckRunId?: string | null
			lastCheckTreeHash?: string | null
		},
	) {
		return yield* catalogIo('RepoSessionIndex.updateSession', () =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).updateSession({
				ownerId: input.userId,
				sessionId: input.id,
				sessionBranch: input.sessionBranch,
				sourceBranch: input.sourceBranch,
				baseCommit: input.baseCommit,
				sourceRoot: input.sourceRoot,
				conversationId: input.conversationId,
				status: input.status,
				expiresAt: input.expiresAt,
				lastCheckpointAt: input.lastCheckpointAt,
				lastCheckpointCommit: input.lastCheckpointCommit,
				lastCheckRunId: input.lastCheckRunId,
				lastCheckTreeHash: input.lastCheckTreeHash,
			}),
		)
	},
)

export const deleteRepoSession = Effect.fn('repo-sessions.deleteRepoSession')(
	function* (
		env: RepoSessionCatalogEnv,
		input: {
			userId: OwnerId
			sessionId: string
		},
	) {
		return yield* catalogIo('RepoSessionIndex.deleteSession', () =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).deleteSession({
				ownerId: input.userId,
				sessionId: input.sessionId,
			}),
		)
	},
)

export const countActiveRepoSessions = Effect.fn(
	'repo-sessions.countActiveRepoSessions',
)(function* (env: RepoSessionCatalogEnv, userId: OwnerId) {
	return yield* catalogIo('RepoSessionIndex.countActive', () =>
		repoSessionIndexRpc({ env, userId }).countActive({
			ownerId: userId,
		}),
	)
})

export const hasActiveRepoSessionForSource = Effect.fn(
	'repo-sessions.hasActiveRepoSessionForSource',
)(function* (
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sourceId: string
	},
) {
	return yield* catalogIo('RepoSessionIndex.hasActiveForSource', () =>
		repoSessionIndexRpc({
			env,
			userId: input.userId,
		}).hasActiveForSource({
			ownerId: input.userId,
			sourceId: input.sourceId,
		}),
	)
})
