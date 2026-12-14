import { expect, test } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { seed } from '#worker/test-support/org-transfer.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { runScheduledLane } from '#worker/scheduled/scheduled-lanes.ts'
import { startOrgTransferStaging } from './staging-journal.ts'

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
