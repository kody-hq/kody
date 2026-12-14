import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { deletePublishedPayload } from '#worker/package-runtime/published-payload-kv.ts'
import { transferIdFromArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { finishStagedOrgTransferStorage } from './stage-storage.ts'
import { abortOrgTransferStaging } from './staging-journal.ts'

const artifactWriterGraceMs = 3 * 60_000
const cleanupPageSize = 32

export async function cleanupOrgTransferStaging(input: {
	env: Env
	transferId: string
	now: number
	abort?: true
}) {
	const { env, transferId, now } = input
	const db = env.APP_DB
	if (input.abort) await abortOrgTransferStaging(db, transferId)
	else
		await db
			.prepare(
				`UPDATE org_transfer_staging SET state = 'aborted'
		 WHERE transfer_id = ? AND state = 'staging' AND expires_at_ms <= ?`,
			)
			.bind(transferId, now)
			.run()
	const journal = await db
		.prepare(
			`SELECT source_owner_id, target_owner_id, state, expires_at_ms
		 FROM org_transfer_staging WHERE transfer_id = ? AND cleaned_at_ms IS NULL`,
		)
		.bind(transferId)
		.first<{
			source_owner_id: OwnerId
			target_owner_id: OwnerId
			state: 'staging' | 'aborted' | 'committed'
			expires_at_ms: number
		}>()
	if (!journal || journal.state === 'staging') return
	const { results: resources } = await db
		.prepare(
			`SELECT kind, resource_key FROM org_transfer_staged_resources
		 WHERE transfer_id = ? AND (kind = 'storage' OR ?)
		 ORDER BY kind DESC, resource_key LIMIT ?`,
		)
		.bind(
			transferId,
			journal.state === 'committed' ||
				now >= journal.expires_at_ms + artifactWriterGraceMs
				? 1
				: 0,
			cleanupPageSize,
		)
		.all<{ kind: 'storage' | 'artifact'; resource_key: string }>()
	for (const resource of resources) {
		if (resource.kind === 'storage') {
			await finishStagedOrgTransferStorage({
				env,
				transferId,
				from: journal.source_owner_id,
				to: journal.target_owner_id,
				storageIds: [resource.resource_key],
			})
		} else if (journal.state === 'aborted') {
			if (transferIdFromArtifactKey(resource.resource_key) !== transferId)
				throw new Error('Refusing to delete a non-transfer artifact key.')
			await deletePublishedPayload(
				env.BUNDLE_ARTIFACTS_KV,
				resource.resource_key,
			)
		}
		await db
			.prepare(
				`DELETE FROM org_transfer_staged_resources
			 WHERE transfer_id = ? AND kind = ? AND resource_key = ?`,
			)
			.bind(transferId, resource.kind, resource.resource_key)
			.run()
	}
	const finish = db
		.prepare(
			`UPDATE org_transfer_staging SET cleaned_at_ms = ?
		 WHERE transfer_id = ? AND state != 'staging' AND cleaned_at_ms IS NULL
		  AND NOT EXISTS (SELECT 1 FROM org_transfer_staged_resources WHERE transfer_id = ?)`,
		)
		.bind(now, transferId, transferId)
	await db.batch([
		finish,
		db
			.prepare(
				`DELETE FROM org_transfer_artifact_batches WHERE transfer_id IN (
			  SELECT transfer_id FROM org_transfer_staging WHERE transfer_id = ? AND cleaned_at_ms IS NOT NULL
			 )`,
			)
			.bind(transferId),
		db
			.prepare(
				`DELETE FROM org_transfer_artifact_plans WHERE transfer_id IN (
			  SELECT transfer_id FROM org_transfer_staging WHERE transfer_id = ? AND cleaned_at_ms IS NOT NULL
			 )`,
			)
			.bind(transferId),
	])
}
