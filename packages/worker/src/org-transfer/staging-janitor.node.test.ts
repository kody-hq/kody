import { expect, test, vi } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { seed } from '#worker/test-support/org-transfer.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { runScheduledLane } from '#worker/scheduled/scheduled-lanes.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	recordOrgTransferJobUndo,
	startOrgTransferStaging,
} from './staging-journal.ts'
import { sweepOrgTransferStaging } from './staging-janitor.ts'
import {
	cleanupOrgTransferStaging,
	orgTransferCleanupPageSize,
} from './staging-cleanup.ts'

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
	sqlite.exec(`
		INSERT INTO org_transfer_artifact_plans VALUES ('committed', 'source', '{}');
		INSERT INTO org_transfer_artifact_batches VALUES ('committed', 'source', 0, '[]');
		INSERT INTO org_transfer_artifact_publications VALUES ('source', 'serving', 'committed');
	`)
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
	for (const table of [
		'org_transfer_staged_resources',
		'org_transfer_artifact_plans',
		'org_transfer_artifact_batches',
	]) {
		expect(
			sqlite
				.prepare(`SELECT 1 FROM ${table} WHERE transfer_id = 'committed'`)
				.get(),
		).toBeUndefined()
	}
	expect(
		sqlite
			.prepare(
				'SELECT transfer_id FROM committed_org_transfer_artifact_publications',
			)
			.get(),
	).toEqual({ transfer_id: 'committed' })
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
	const logged = vi.spyOn(console, 'info')
	await sweepOrgTransferStaging(env, now)
	expect(logged).toHaveBeenCalledWith('org-transfer-janitor-attempt', {
		transferId: 'failing-0',
		now,
	})
	expect(logged).toHaveBeenCalledWith(
		expect.stringContaining('org-transfer-janitor-cleanup:failing-0'),
	)
	expect(logged).toHaveBeenCalledWith(
		expect.stringContaining(
			`org-transfer-cleanup-resource:failing-0:artifact:${transferArtifactKey('fixture', 'failing-0')}`,
		),
	)
	logged.mockRestore()
	expect(store.has(healthy)).toBe(true)
	await sweepOrgTransferStaging(env, now + 1)
	expect(store.has(healthy)).toBe(false)
	expect(store.size).toBe(8)
})

test('the janitor releases remaining aborted storage holds before their expiry', async () => {
	const { db, sqlite } = await seed()
	const transferId = 'large-abort'
	const storageIds = Array.from(
		{ length: orgTransferCleanupPageSize + 1 },
		(_, index) => `package:${index}`,
	)
	const { expiresAt } = await startOrgTransferStaging(db, {
		transferId,
		from: 'source',
		to: 'target',
		fingerprint: 'fixture',
		storageIds,
	})
	const held = new Set(
		storageIds.flatMap((storageId) =>
			['source', 'target'].map((owner) => JSON.stringify([owner, storageId])),
		),
	)
	const env = {
		APP_DB: db,
		STORAGE_RUNNER: {
			idFromName: (name: string) => name,
			get: (name: string) => ({
				finishOrgTransferHold: async (input: { transferId: string }) =>
					input.transferId === transferId && held.delete(name),
			}),
		},
	} as unknown as Env
	await cleanupOrgTransferStaging({
		env,
		transferId,
		abort: true,
		now: expiresAt - 2,
	})
	expect(held.size).toBe(2)
	await sweepOrgTransferStaging(env, expiresAt - 1)
	expect(held.size).toBe(0)
	expect(
		sqlite
			.prepare(
				'SELECT state, cleaned_at_ms FROM org_transfer_staging WHERE transfer_id = ?',
			)
			.get(transferId),
	).toEqual({ state: 'aborted', cleaned_at_ms: expiresAt - 1 })
})

test('janitor rotates past a full failed cleanup page and retries its resources', async () => {
	const { db, sqlite } = await seed()
	const now = Date.now()
	const transferId = 'failed-resource-page'
	const { kv, store } = createMemoryKvNamespace()
	const healthy = transferArtifactKey('z-healthy', transferId)
	let failDeletes = true
	const remove = vi.fn(async (key: string) => {
		if (failDeletes && key !== healthy) throw new Error('fixture delete failed')
		await kv.delete(key)
	})
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: { ...kv, delete: remove },
	} as unknown as Env
	await startOrgTransferStaging(db, {
		transferId,
		from: 'source',
		to: 'target',
		fingerprint: 'fixture',
		storageIds: [],
	})
	for (const key of [
		...Array.from({ length: orgTransferCleanupPageSize }, (_, i) =>
			transferArtifactKey(`failing-${i}`, transferId),
		),
		healthy,
	]) {
		await kv.put(key, key)
		sqlite
			.prepare(
				"INSERT INTO org_transfer_staged_resources (transfer_id, kind, resource_key) VALUES (?, 'artifact', ?)",
			)
			.run(transferId, key)
	}
	sqlite
		.prepare('UPDATE org_transfer_staging SET expires_at_ms = ?')
		.run(now - 180_001)
	await sweepOrgTransferStaging(env, now)
	expect(remove).toHaveBeenCalledTimes(orgTransferCleanupPageSize)
	expect(store.has(healthy)).toBe(true)
	await sweepOrgTransferStaging(env, now + 1)
	expect(store.has(healthy)).toBe(false)
	expect(store.size).toBe(orgTransferCleanupPageSize)
	failDeletes = false
	await sweepOrgTransferStaging(env, now + 2)
	expect(store.size).toBe(0)
	expect(
		sqlite
			.prepare(
				'SELECT cleaned_at_ms FROM org_transfer_staging WHERE transfer_id = ?',
			)
			.get(transferId),
	).toEqual({ cleaned_at_ms: now + 2 })
})

test('explicit abort rolls jobs back before expiry and preserves the artifact grace period', async () => {
	const { db, sqlite } = await seed()
	const transferId = 'refused-apply'
	const { expiresAt } = await startOrgTransferStaging(db, {
		transferId,
		from: 'source',
		to: 'target',
		fingerprint: 'fixture',
		storageIds: [],
	})
	await recordOrgTransferJobUndo(db, transferId, [
		{ jobId: 'job', previousContext: '{}' },
	])
	const key = transferArtifactKey('snapshot', transferId)
	sqlite
		.prepare(
			"INSERT INTO org_transfer_staged_resources (transfer_id, kind, resource_key) VALUES (?, 'artifact', ?)",
		)
		.run(transferId, key)
	const { kv, store } = createMemoryKvNamespace({ [key]: 'staged' })
	const rollbackJobOwner = vi.fn(async () => {
		expect(
			sqlite
				.prepare('SELECT state FROM org_transfer_staging WHERE transfer_id = ?')
				.get(transferId),
		).toEqual({ state: 'aborted' })
	})
	const alarms = vi.fn(async ({ userId }: { userId: string }) => ({
		ok: true,
		userId,
		nextRunAt: null,
	}))
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: kv,
		JOBS: { rollbackJobOwner, syncAlarm: alarms },
	} as unknown as Env
	await cleanupOrgTransferStaging({
		env,
		transferId,
		now: expiresAt - 1,
		abort: true,
	})
	expect(rollbackJobOwner).toHaveBeenCalledOnce()
	expect(alarms).toHaveBeenCalledTimes(2)
	expect(store.has(key)).toBe(true)
	expect(
		sqlite
			.prepare(
				'SELECT job_undo_json, cleaned_at_ms FROM org_transfer_staging WHERE transfer_id = ?',
			)
			.get(transferId),
	).toEqual({ job_undo_json: null, cleaned_at_ms: null })
})

test('janitor rolls jobs back after an unconfirmed apply but not after a committed apply', async () => {
	consoleError.mockImplementation(() => {})
	const { db, sqlite } = await seed()
	const now = Date.now()
	const owners = new Map([
		['abandoned', 'target'],
		['committed', 'target'],
	])
	const jobs = {
		async rollbackJobOwner(input: {
			transferId: string
			jobId: string
			fromUserId: string
			toUserId: string
			previousContext: string
		}) {
			expect(input).toMatchObject({
				transferId: 'abandoned',
				jobId: 'abandoned',
				previousContext: '{"old":true}',
			})
			if (owners.get(input.jobId) === input.fromUserId)
				owners.set(input.jobId, input.toUserId)
		},
		async syncAlarm({ userId }: { userId: string }) {
			alarmAttempts.push(userId)
			if (userId === 'target' && alarmAttempts.length === 2)
				throw new Error('alarm unavailable')
			return { ok: true, userId, nextRunAt: null }
		},
	}
	const alarmAttempts: Array<string> = []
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
	expect(consoleError).toHaveBeenCalledWith(
		'job-scheduler',
		expect.stringContaining('"event":"sync_alarm_request_failed"'),
	)
	expect(alarmAttempts).toEqual(['source', 'target'])
	expect(
		sqlite
			.prepare(
				"SELECT cleaned_at_ms FROM org_transfer_staging WHERE transfer_id = 'abandoned'",
			)
			.get(),
	).toEqual({ cleaned_at_ms: null })
	await sweepOrgTransferStaging(env, now + 1)
	expect(alarmAttempts).toEqual(['source', 'target', 'source', 'target'])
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
