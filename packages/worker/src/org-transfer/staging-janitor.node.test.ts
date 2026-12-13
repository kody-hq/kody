import { expect, test } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { seed } from '#worker/test-support/org-transfer.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { runScheduledLane } from '#worker/scheduled/scheduled-lanes.ts'
import {
	recordOrgTransferJobUndo,
	startOrgTransferStaging,
} from './staging-journal.ts'
import { sweepOrgTransferStaging } from './staging-janitor.ts'

test('janitor clears an expired orphan and leaves active and committed payloads alone', async () => {
	const { db, sqlite } = await seed()
	const { kv, store } = createMemoryKvNamespace({ canonical: 'original' })
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const now = Date.now()
	for (const transferId of ['orphan', 'active', 'committed']) {
		await startOrgTransferStaging(db, {
			transferId,
			from: 'source',
			to: 'target',
			fingerprint: 'fixture',
			storageIds: [],
		})
		const key = transferArtifactKey('canonical', transferId)
		await kv.put(key, transferId)
		sqlite
			.prepare(
				"INSERT INTO org_transfer_staged_resources (transfer_id, kind, resource_key) VALUES (?, 'artifact', ?)",
			)
			.run(transferId, key)
	}
	sqlite
		.prepare(
			"UPDATE org_transfer_staging SET expires_at_ms = ? WHERE transfer_id = 'orphan'",
		)
		.run(now - 180_001)
	sqlite.exec(
		"UPDATE org_transfer_staging SET state = 'committed' WHERE transfer_id = 'committed'",
	)
	const tick = () =>
		runScheduledLane({
			env,
			lane: 'repo_session_cleanup',
			scheduledAt: new Date(now),
		})
	await tick()
	await tick()
	expect([...store.keys()]).toEqual([
		'canonical',
		transferArtifactKey('canonical', 'active'),
		transferArtifactKey('canonical', 'committed'),
	])
	expect(
		sqlite
			.prepare(
				'SELECT transfer_id, state, cleaned_at_ms FROM org_transfer_staging ORDER BY transfer_id',
			)
			.all(),
	).toEqual([
		{ transfer_id: 'active', state: 'staging', cleaned_at_ms: null },
		{ transfer_id: 'committed', state: 'committed', cleaned_at_ms: now },
		{ transfer_id: 'orphan', state: 'aborted', cleaned_at_ms: now },
	])
})

test('the next janitor tick selects an unattempted transfer despite eight failing cleanups', async () => {
	const { db, sqlite } = await seed()
	const now = Date.now()
	const { kv, store } = createMemoryKvNamespace()
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: {
			...kv,
			async delete(key: string) {
				if (!key.includes(':healthy:')) throw new Error('fixture delete failed')
				await kv.delete(key)
			},
		},
	} as Env
	for (const transferId of [
		...Array.from({ length: 8 }, (_, i) => `failing-${i}`),
		'healthy',
	]) {
		await startOrgTransferStaging(db, {
			transferId,
			from: 'source',
			to: 'target',
			fingerprint: 'fixture',
			storageIds: [],
		})
		const key = transferArtifactKey('fixture', transferId)
		await kv.put(key, transferId)
		sqlite
			.prepare(
				"INSERT INTO org_transfer_staged_resources (transfer_id, kind, resource_key) VALUES (?, 'artifact', ?)",
			)
			.run(transferId, key)
	}
	sqlite
		.prepare('UPDATE org_transfer_staging SET expires_at_ms = ?')
		.run(now - 180_001)
	const healthy = transferArtifactKey('fixture', 'healthy')
	await sweepOrgTransferStaging(env, now)
	expect(store.has(healthy)).toBe(true)
	await sweepOrgTransferStaging(env, now + 1)
	expect(store.has(healthy)).toBe(false)
	expect(store.size).toBe(8)
})

test('janitor rolls jobs back after an unconfirmed apply but not after a committed apply', async () => {
	const { db, sqlite } = await seed()
	const now = Date.now()
	const owners = new Map([
		['abandoned', 'target'],
		['committed', 'target'],
	])
	const jobs = {
		async getJobById({ userId, jobId }: { userId: string; jobId: string }) {
			return owners.get(jobId) === userId ? { id: jobId } : null
		},
		async transferJobsOwner(input: {
			fromUserId: string
			toUserId: string
			jobs: Array<{
				jobId: string
				callerContextJson: string
				expectedCallerContextJson: string
			}>
		}) {
			expect(input.jobs).toEqual([
				{
					jobId: 'abandoned',
					callerContextJson: '{"old":true}',
					expectedCallerContextJson: '{"new":true}',
				},
			])
			expect(owners.get('abandoned')).toBe(input.fromUserId)
			owners.set('abandoned', input.toUserId)
		},
	}
	const env = { APP_DB: db, JOBS: jobs } as unknown as Env
	for (const transferId of owners.keys()) {
		await startOrgTransferStaging(db, {
			transferId,
			from: 'source',
			to: 'target',
			fingerprint: 'fixture',
			storageIds: [],
		})
		await recordOrgTransferJobUndo(db, transferId, [
			{
				jobId: transferId,
				previousContext: '{"old":true}',
				targetContext: '{"new":true}',
			},
		])
	}
	sqlite
		.prepare(
			"UPDATE org_transfer_staging SET expires_at_ms = ? WHERE transfer_id = 'abandoned'",
		)
		.run(now - 180_001)
	sqlite.exec(
		"UPDATE org_transfer_staging SET state = 'committed' WHERE transfer_id = 'committed'",
	)
	await sweepOrgTransferStaging(env, now)
	await sweepOrgTransferStaging(env, now + 1)
	expect([...owners]).toEqual([
		['abandoned', 'source'],
		['committed', 'target'],
	])
	expect(
		sqlite
			.prepare(
				'SELECT COUNT(*) AS count FROM org_transfer_staging WHERE job_undo_json IS NULL AND cleaned_at_ms IS NOT NULL',
			)
			.get(),
	).toEqual({ count: 2 })
})

test('repository session cleanup still runs when staging enumeration fails', async () => {
	const { sqlite } = await seed()
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries })
	sqlite.exec('DROP TABLE org_transfer_staging')
	await expect(
		runScheduledLane({
			env: { APP_DB: db } as Env,
			lane: 'repo_session_cleanup',
			scheduledAt: new Date(),
		}),
	).rejects.toThrow('Repository session maintenance failed.')
	expect(
		queries.some((query) =>
			query.includes('SELECT user_id, due_at FROM repo_session_due_owners'),
		),
	).toBe(true)
})
