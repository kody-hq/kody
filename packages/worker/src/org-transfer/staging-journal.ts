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
