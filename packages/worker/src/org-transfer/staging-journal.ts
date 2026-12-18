import { runD1WithRetry } from '#worker/d1-retry.ts'
import {
	orgTransferStagingAbortSources,
	orgTransferStagingCommitSources,
	orgTransferStagingExpirySources,
	orgTransferStagingTerminalStates,
	type OrgTransferStagingState,
} from './staging-state.ts'

const orgTransferFreezeMs = 5 * 60_000

export function orgTransferStagingStartedAt(expiresAt: number) {
	return new Date(expiresAt - orgTransferFreezeMs).toISOString()
}

export type OrgTransferStorageHold = {
	transferId: string
	role: 'source' | 'target'
	storageId: string
	ownerId: string
	expiresAt: number
}

export type OrgTransferJobUndo = {
	jobId: string
	previousContext: string
}

// A guest transfer reads the source jobs from a separate database. A move
// that starts and rolls back during that read can hide a job without
// leaving a pending flag. Journal rows are retained and terminal transitions
// are one-way, so compare the count for these two orgs as well.
const transferSnapshotSql = `SELECT
	COUNT(*) FILTER (WHERE state != 'staging') AS settled,
	COUNT(*) FILTER (
		WHERE cleaned_at_ms IS NULL AND state != 'committed' AND job_undo_json IS NOT NULL
		  AND NOT (transfer_id IS ?3 AND state = 'staging' AND source_owner_id = ?1
			AND target_owner_id = ?2 AND fingerprint IS ?4 AND expires_at_ms > unixepoch('subsec') * 1000)
	) AS pending
	FROM org_transfer_staging
	WHERE source_owner_id IN (?1, ?2) OR target_owner_id IN (?1, ?2)`

export async function readOrgTransferJobFence(
	db: D1Database,
	from: string,
	to: string,
	active?: { transferId: string; fingerprint: string },
) {
	const snapshot = await db
		.prepare(transferSnapshotSql)
		.bind(from, to, active?.transferId ?? null, active?.fingerprint ?? null)
		.first<{ settled: number; pending: number }>()
	if (!snapshot) throw new Error('Could not read the job transfer journal.')
	return {
		pending: snapshot.pending > 0,
		// Run immediately before the guarded journal commit in the same batch.
		guard(current = active) {
			return db
				.prepare(
					`SELECT CASE WHEN EXISTS (
					SELECT 1 FROM (${transferSnapshotSql}) WHERE pending > 0 OR settled != ?5
				) THEN json('overlapping org job transfer') END`,
				)
				.bind(
					from,
					to,
					current?.transferId ?? null,
					current?.fingerprint ?? null,
					snapshot.settled,
				)
		},
	}
}

export async function recordOrgTransferJobUndo(
	db: D1Database,
	transferId: string,
	jobs: ReadonlyArray<OrgTransferJobUndo>,
) {
	const json = JSON.stringify(jobs)
	const result = await db
		.prepare(
			`UPDATE org_transfer_staging SET job_undo_json = ?
		 WHERE transfer_id = ? AND state = 'staging' AND expires_at_ms > unixepoch('subsec') * 1000
		   AND (job_undo_json IS NULL OR job_undo_json = ?)`,
		)
		.bind(json, transferId, json)
		.run()
	if (result.meta.changes !== 1)
		throw new Error('Could not record job rollback for active org transfer.')
	return transferId
}

/** Direct transfers copy storage inline, but still need durable undo across the jobs RPC. */
export async function stageOrgTransferJobs(
	db: D1Database,
	input: {
		from: string
		to: string
		fingerprint: string
		jobs: ReadonlyArray<OrgTransferJobUndo>
	},
) {
	// A retry of the same plan must not reuse an earlier attempt's abort fence.
	const transferId = crypto.randomUUID()
	const journal = { transferId, fingerprint: input.fingerprint }
	await startOrgTransferStaging(db, {
		...journal,
		from: input.from,
		to: input.to,
		storageIds: [],
	})
	await recordOrgTransferJobUndo(db, transferId, input.jobs)
	await markOrgTransferStagingVerified(db, journal)
	return {
		transferId,
		statements: () => commitOrgTransferStagingStatements(db, journal),
		committed: () =>
			runD1WithRetry(async () => {
				// Fence a delayed batch before deciding whether to undo side effects.
				if (await abortOrgTransferStaging(db, transferId)) return false
				const row = await db
					.prepare(
						'SELECT state FROM org_transfer_staging WHERE transfer_id = ?',
					)
					.bind(transferId)
					.first<{ state: OrgTransferStagingState }>()
				if (row?.state === 'committed') return true
				if (row?.state === 'aborted') return false
				throw new Error('Could not determine the org transfer commit outcome.')
			}),
	}
}

export async function startOrgTransferStaging(
	db: D1Database,
	input: {
		transferId: string
		from: string
		to: string
		fingerprint: string
		storageIds: ReadonlyArray<string>
	},
) {
	const { transferId, from, to, fingerprint, storageIds } = input
	const manifest = JSON.stringify([...new Set(storageIds)].sort())
	await db.batch([
		db
			.prepare(
				`INSERT INTO org_transfer_staging
				 (transfer_id, source_owner_id, target_owner_id, fingerprint, storage_ids_json, expires_at_ms, state)
				 VALUES (?, ?, ?, ?, ?, CAST(unixepoch('subsec') * 1000 AS INTEGER) + ?, 'staging')
				 ON CONFLICT (transfer_id) DO NOTHING`,
			)
			.bind(transferId, from, to, fingerprint, manifest, orgTransferFreezeMs),
		db
			.prepare(
				`INSERT INTO org_transfer_staged_resources (transfer_id, kind, resource_key)
				 SELECT s.transfer_id, 'storage', j.value
				 FROM org_transfer_staging s CROSS JOIN json_each(s.storage_ids_json) j
				 WHERE s.transfer_id = ? AND s.state = 'staging'
				   AND s.source_owner_id = ? AND s.target_owner_id = ? AND s.fingerprint = ?
				   AND s.storage_ids_json = ?
				 ON CONFLICT DO NOTHING`,
			)
			.bind(transferId, from, to, fingerprint, manifest),
	])
	const row = await db
		.prepare(
			`SELECT expires_at_ms AS expiresAt FROM org_transfer_staging
			 WHERE transfer_id = ? AND source_owner_id = ? AND target_owner_id = ?
			   AND fingerprint = ? AND storage_ids_json = ? AND state = 'staging'
			   AND expires_at_ms > unixepoch('subsec') * 1000`,
		)
		.bind(transferId, from, to, fingerprint, manifest)
		.first<{ expiresAt: number }>()
	if (!row) throw new Error('Org transfer staging is no longer active.')
	return row
}

export async function abortOrgTransferStaging(
	db: D1Database,
	transferId: string,
) {
	const aborted = await db
		.prepare(
			`UPDATE org_transfer_staging SET state = 'aborted'
			 WHERE transfer_id = ? AND state IN ${orgTransferStagingAbortSources}`,
		)
		.bind(transferId)
		.run()
	return aborted.meta.changes > 0
}

export async function markOrgTransferStagingVerified(
	db: D1Database,
	input: { transferId: string; fingerprint: string },
) {
	const result = await db
		.prepare(
			`UPDATE org_transfer_staging SET verified_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
			 WHERE transfer_id = ? AND fingerprint = ? AND state = 'staging'
			   AND expires_at_ms > unixepoch('subsec') * 1000`,
		)
		.bind(input.transferId, input.fingerprint)
		.run()
	if (result.meta.changes !== 1)
		throw new Error('Org transfer staging is no longer active.')
}

export async function resolveOrgTransferStorageHold(
	db: D1Database,
	hold: OrgTransferStorageHold,
) {
	const owner = hold.role === 'source' ? 'source_owner_id' : 'target_owner_id'
	if (Date.now() >= hold.expiresAt) {
		await db
			.prepare(
				`UPDATE org_transfer_staging SET state = 'aborted'
				 WHERE transfer_id = ? AND ${owner} = ? AND state IN ${orgTransferStagingExpirySources}
				   AND expires_at_ms <= unixepoch('subsec') * 1000`,
			)
			.bind(hold.transferId, hold.ownerId)
			.run()
	}
	const row = await db
		.prepare(
			`SELECT CASE WHEN EXISTS (SELECT 1 FROM org_transfer_staged_resources r
				WHERE r.transfer_id = s.transfer_id AND r.kind = 'storage' AND r.resource_key = ?)
				THEN s.state ELSE 'cleaned' END AS state
			 FROM org_transfer_staging s
			 WHERE s.transfer_id = ? AND s.${owner} = ? AND s.expires_at_ms = ?
			   AND (
				EXISTS (SELECT 1 FROM org_transfer_staged_resources r
					WHERE r.transfer_id = s.transfer_id AND r.kind = 'storage' AND r.resource_key = ?)
				OR (s.state IN ${orgTransferStagingTerminalStates} AND EXISTS (
					SELECT 1 FROM json_each(s.storage_ids_json) WHERE value = ?
				))
			   )`,
		)
		.bind(
			hold.storageId,
			hold.transferId,
			hold.ownerId,
			hold.expiresAt,
			hold.storageId,
			hold.storageId,
		)
		.first<{ state: OrgTransferStagingState | 'cleaned' }>()
	return row?.state ?? null
}

export function commitOrgTransferStagingStatements(
	db: D1Database,
	input: { transferId: string; fingerprint: string },
): Array<D1PreparedStatement> {
	return [
		db
			.prepare(
				`SELECT CASE WHEN NOT EXISTS (
					SELECT 1 FROM org_transfer_staging
					WHERE transfer_id = ? AND fingerprint = ? AND state IN ${orgTransferStagingCommitSources}
					  AND verified_at_ms IS NOT NULL
					  AND expires_at_ms > unixepoch('subsec') * 1000
				) THEN json('org transfer staging expired or no longer active') END`,
			)
			.bind(input.transferId, input.fingerprint),
		db
			.prepare(
				`UPDATE org_transfer_staging
				 SET state = 'committed', committed_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
				 WHERE transfer_id = ?`,
			)
			.bind(input.transferId),
	]
}
