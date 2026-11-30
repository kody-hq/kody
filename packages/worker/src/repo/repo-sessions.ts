import { maxD1BoundParameters } from '@kody-internal/shared/chunk.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { repoSessionStorageBucketId } from '#worker/storage-buckets/service.ts'
import {
	repoSessionIndexRpc,
	type RepoSessionIndexEnv,
} from './repo-session-index-client.ts'
import type { RepoSessionRow } from './types.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export type RepoSessionCatalogEnv = RepoSessionIndexEnv

export async function insertRepoSession(
	env: RepoSessionCatalogEnv,
	row: RepoSessionRow,
): Promise<void> {
	await withDeadline(
		{
			label: 'repo_session_index.insert_session',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({ env, userId: row.user_id }).insertSession({
				ownerId: row.user_id,
				row,
			}),
	)
}

export async function getRepoSessionById(
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sessionId: string
	},
): Promise<RepoSessionRow | null> {
	return await withDeadline(
		{
			label: 'repo_session_index.get_session_by_id',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).getSessionById({
				ownerId: input.userId,
				sessionId: input.sessionId,
			}),
	)
}

export async function getActiveRepoSessionByConversation(
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		conversationId: string
	},
): Promise<RepoSessionRow | null> {
	return await withDeadline(
		{
			label: 'repo_session_index.get_active_by_conversation',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).getActiveByConversation({
				ownerId: input.userId,
				conversationId: input.conversationId,
			}),
	)
}

export async function listRepoSessionsBySource(
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sourceId: string
	},
): Promise<Array<RepoSessionRow>> {
	return await withDeadline(
		{
			label: 'repo_session_index.list_by_source',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).listBySource({
				ownerId: input.userId,
				sourceId: input.sourceId,
			}),
	)
}

export async function deleteRepoSessionsBySourceForUser(
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sourceId: string
	},
): Promise<number> {
	const sessions = await listRepoSessionsBySource(env, input)
	const chunkSize = maxD1BoundParameters - 1
	for (let start = 0; start < sessions.length; start += chunkSize) {
		const chunk = sessions.slice(start, start + chunkSize)
		const placeholders = chunk.map(() => '?').join(', ')
		await env.APP_DB.prepare(
			`DELETE FROM user_storage_buckets
			WHERE user_id = ?
				AND kind = 'repo_session'
				AND storage_id IN (${placeholders})${andLiveDeletedAtSql()}`,
		)
			.bind(
				input.userId,
				...chunk.map((session) => repoSessionStorageBucketId(session.id)),
			)
			.run()
	}
	return await withDeadline(
		{
			label: 'repo_session_index.delete_by_source',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).deleteBySource({
				ownerId: input.userId,
				sourceId: input.sourceId,
			}),
	)
}

export async function listRepoSessionsByUser(
	env: RepoSessionCatalogEnv,
	userId: OwnerId,
): Promise<Array<RepoSessionRow>> {
	return await withDeadline(
		{
			label: 'repo_session_index.list_by_user',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({
				env,
				userId,
			}).listByUser({ ownerId: userId }),
	)
}

export async function updateRepoSession(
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
): Promise<boolean> {
	return await withDeadline(
		{
			label: 'repo_session_index.update_session',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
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
}

export async function deleteRepoSession(
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sessionId: string
	},
): Promise<boolean> {
	return await withDeadline(
		{
			label: 'repo_session_index.delete_session',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).deleteSession({
				ownerId: input.userId,
				sessionId: input.sessionId,
			}),
	)
}

export async function countActiveRepoSessions(
	env: RepoSessionCatalogEnv,
	userId: OwnerId,
): Promise<number> {
	return await withDeadline(
		{
			label: 'repo_session_index.count_active',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({ env, userId }).countActive({
				ownerId: userId,
			}),
	)
}

export async function hasActiveRepoSessionForSource(
	env: RepoSessionCatalogEnv,
	input: {
		userId: OwnerId
		sourceId: string
	},
): Promise<boolean> {
	return await withDeadline(
		{
			label: 'repo_session_index.has_active_for_source',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionIndexRpc({
				env,
				userId: input.userId,
			}).hasActiveForSource({
				ownerId: input.userId,
				sourceId: input.sourceId,
			}),
	)
}
