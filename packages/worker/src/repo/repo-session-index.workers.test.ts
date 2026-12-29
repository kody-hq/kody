import { env, runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { repoSessionIndexDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { RepoSessionIndex } from './repo-session-index-do.ts'
import { RepoSession } from './repo-session-do.ts'
import { repoSessionIndexRpc } from './repo-session-index-client.ts'
import { flushDurableObjectUsageWrites } from '#worker/usage/durable-object-usage.ts'
import type { RepoSessionRow } from './types.ts'

import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
function sessionRow(
	overrides: Partial<RepoSessionRow> & Pick<RepoSessionRow, 'id' | 'user_id'>,
): RepoSessionRow {
	// Keep `updated_at` and published `expires_at` in the future of "now" so
	// insertSession does not set an immediate due-cleanup alarm. See
	// unusedAbandonedSessionRetentionMs in repo-session-due.ts.
	const now = new Date().toISOString()
	return {
		source_id: 'source-1',
		source_repo_id: 'repo-1',
		session_branch: `sessions/${overrides.id}`,
		source_branch: 'main',
		base_commit: 'commit',
		source_root: '/',
		conversation_id: null,
		status: 'active',
		expires_at: null,
		last_checkpoint_at: null,
		last_checkpoint_commit: null,
		last_check_run_id: null,
		last_check_tree_hash: null,
		created_at: now,
		updated_at: now,
		...overrides,
	}
}

async function prepareSessionCatalog() {
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS repo_session_due_owners (
			user_id TEXT PRIMARY KEY NOT NULL,
			due_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
	).run()
}

test('workspace SQL writes are counted only after the catalog identifies the owner', async () => {
	await prepareSessionCatalog()
	const userId = ownerIdFromStored(crypto.randomUUID())
	const sessionId = crypto.randomUUID()
	await repoSessionIndexRpc({ env, userId }).insertSession({
		ownerId: userId,
		row: sessionRow({ id: sessionId, user_id: userId, status: 'discarded' }),
	})
	const stub = env.REPO_SESSION.getByName(sessionId)
	await runInDurableObject(stub, async (_, ctx) => {
		const points: Array<AnalyticsEngineDataPoint> = []
		const session = new RepoSession(ctx, {
			...env,
			SENTRY_ENVIRONMENT: 'production',
			USAGE_EVENTS: {
				writeDataPoint(point) {
					if (point) points.push(point)
				},
			},
		})
		await session.workspace.writeFile('/notes.txt', 'Draft')
		await flushDurableObjectUsageWrites()
		expect(points).toHaveLength(0)
		// A closed session still has a verified owner but never opens a remote.
		await expect(session.getSessionInfo({ sessionId, userId })).rejects.toThrow(
			'is discarded',
		)
		await flushDurableObjectUsageWrites()
		const writes = points.filter((point) =>
			point.blobs?.includes('durable_object_rows_written'),
		)
		expect(writes).toHaveLength(1)
		expect(writes[0]?.blobs).toEqual(
			expect.arrayContaining([userId, 'RepoSession']),
		)
		expect(writes[0]?.doubles?.[2]).toBeGreaterThan(0)
	})
})

test('RepoSessionIndex is the catalog authority for one user', async () => {
	await prepareSessionCatalog()
	const userId = ownerIdFromStored(`index-${crypto.randomUUID()}`)
	const stub = env.REPO_SESSION_INDEX.get(
		env.REPO_SESSION_INDEX.idFromName(
			repoSessionIndexDurableObjectName(userId),
		),
	)
	await runInDurableObject(stub, async (instance: RepoSessionIndex) => {
		expect(instance).toBeInstanceOf(RepoSessionIndex)
		await instance.insertSession({
			ownerId: userId,
			row: sessionRow({
				id: 'session-1',
				user_id: userId,
				conversation_id: 'convo-1',
			}),
		})
		await instance.insertSession({
			ownerId: userId,
			row: sessionRow({
				id: 'session-2',
				user_id: userId,
				source_id: 'source-2',
				status: 'published',
				expires_at: '2099-01-01T00:00:00.000Z',
			}),
		})
		expect(await instance.countActive({ ownerId: userId })).toBe(1)
		expect(
			await instance.hasActiveForSource({
				ownerId: userId,
				sourceId: 'source-1',
			}),
		).toBe(true)
		expect(
			(
				await instance.getActiveByConversation({
					ownerId: userId,
					conversationId: 'convo-1',
				})
			)?.id,
		).toBe('session-1')
		expect(
			(await instance.listByUser({ ownerId: userId })).map((row) => row.id),
		).toEqual(['session-2', 'session-1'])
		expect(
			await instance.deleteSession({
				ownerId: userId,
				sessionId: 'session-2',
			}),
		).toBe(true)
		expect(await instance.countActive({ ownerId: userId })).toBe(1)
		const exported = await instance.exportSessions({ ownerId: userId })
		expect(exported.rows.map((row) => row.id)).toEqual(['session-1'])
		expect(exported.total).toBe(1)
		expect(await instance.countAll({ ownerId: userId })).toBe(1)
		await instance.purge({ ownerId: userId })
		expect(await instance.listByUser({ ownerId: userId })).toEqual([])
	})
})
