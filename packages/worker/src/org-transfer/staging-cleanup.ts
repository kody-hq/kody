import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { deletePublishedPayload } from '#worker/package-runtime/published-payload-kv.ts'
import { transferIdFromArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { syncJobManagerAlarm } from '#worker/jobs/manager-client.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { finishStagedOrgTransferStorage } from './stage-storage.ts'
import {
	abortOrgTransferStaging,
	type OrgTransferJobUndo,
} from './staging-journal.ts'
import {
	orgTransferStagingExpirySources,
	orgTransferStagingTerminalStates,
	type OrgTransferStagingState,
} from './staging-state.ts'

const artifactWriterGraceMs = 3 * 60_000
export const orgTransferCleanupPageSize = 32

export async function cleanupOrgTransferStaging(input: {
	env: Env
	transferId: string
	now: number
	abort?: true
	artifactWritersFinished?: true
	storageIds?: ReadonlyArray<string>
}) {
	const { env, transferId, now } = input
	const db = env.APP_DB
	if (input.abort) await abortOrgTransferStaging(db, transferId)
	else
		await db
			.prepare(
				`UPDATE org_transfer_staging SET state = 'aborted'
		 WHERE transfer_id = ? AND state IN ${orgTransferStagingExpirySources} AND expires_at_ms <= ?`,
			)
			.bind(transferId, now)
			.run()
	const journal = await db
		.prepare(
			`SELECT source_owner_id, target_owner_id, state, expires_at_ms, job_undo_json
		 FROM org_transfer_staging WHERE transfer_id = ? AND cleaned_at_ms IS NULL`,
		)
		.bind(transferId)
		.first<{
			source_owner_id: OwnerId
			target_owner_id: OwnerId
			state: OrgTransferStagingState
			expires_at_ms: number
			job_undo_json: string | null
		}>()
	if (!journal || journal.state === 'staging') return
	const { results: resources } = await db
		.prepare(
			`UPDATE org_transfer_staged_resources SET cleanup_attempts = cleanup_attempts + 1
		 WHERE rowid IN (
		   SELECT rowid FROM org_transfer_staged_resources
		   WHERE transfer_id = ? AND (kind = 'storage' OR ?)
		     AND (? IS NULL OR (kind = 'storage' AND resource_key IN (SELECT value FROM json_each(?))))
		   ORDER BY cleanup_attempts, kind DESC, resource_key LIMIT ?
		 )
		 RETURNING kind, resource_key`,
		)
		.bind(
			transferId,
			journal.state === 'committed' ||
				input.artifactWritersFinished ||
				now >= journal.expires_at_ms + artifactWriterGraceMs
				? 1
				: 0,
			input.storageIds ? 1 : null,
			JSON.stringify(input.storageIds ?? []),
			orgTransferCleanupPageSize,
		)
		.all<{ kind: 'storage' | 'artifact'; resource_key: string }>()
	const failures: Array<unknown> = []
	for (const resource of resources) {
		try {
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
		} catch (error) {
			reportHandledError(
				`org-transfer-cleanup-resource:${transferId}:${resource.kind}:${resource.resource_key}`,
				error,
			)
			failures.push(error)
		}
	}
	if (journal.state === 'aborted' && journal.job_undo_json) {
		const jobs = jobsData(env)
		const jobFailures: Array<unknown> = []
		for (const { jobId, previousContext } of JSON.parse(
			journal.job_undo_json,
		) as Array<OrgTransferJobUndo>) {
			try {
				await jobs.rollbackJobOwner({
					transferId,
					jobId,
					fromUserId: journal.target_owner_id,
					toUserId: journal.source_owner_id,
					previousContext,
					updatedAt: new Date(now).toISOString(),
				})
			} catch (error) {
				jobFailures.push(error)
			}
		}
		for (const result of await Promise.allSettled(
			[journal.source_owner_id, journal.target_owner_id].map((userId) =>
				syncJobManagerAlarm({ env, userId }),
			),
		)) {
			if (result.status === 'rejected') jobFailures.push(result.reason)
		}
		if (!jobFailures.length)
			await db
				.prepare(
					`UPDATE org_transfer_staging SET job_undo_json = NULL WHERE transfer_id = ? AND state = 'aborted'`,
				)
				.bind(transferId)
				.run()
		failures.push(...jobFailures)
	}
	if (failures.length === 1) throw failures[0]
	if (failures.length)
		throw new AggregateError(
			failures,
			'Some staged org transfer resources could not be cleaned.',
		)
	const finish = db
		.prepare(
			`UPDATE org_transfer_staging SET cleaned_at_ms = ?, job_undo_json = NULL
		 WHERE transfer_id = ? AND state IN ${orgTransferStagingTerminalStates} AND cleaned_at_ms IS NULL
		  AND (state = 'committed' OR job_undo_json IS NULL)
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
