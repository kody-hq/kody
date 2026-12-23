import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit-outbox.ts'

const maxEvents = 512
const maxEventBytes = 8_192
const pending = `SELECT 1 FROM org_audit_outbox INDEXED BY idx_org_audit_outbox_pending_mapping
	WHERE org_id = ?1
		AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.action') END
			= 'credential.mapping.update'
		AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.resourceId') END = ?2`
const live = `SELECT 1 FROM saved_packages p JOIN orgs o ON o.id = p.user_id
	WHERE p.user_id = ?1 AND p.id = ?2 AND p.deleted_at IS NULL AND o.deleted_at IS NULL`
const coverage = `SELECT complete_at FROM credential_mapping_history_coverage WHERE org_id = ?1`
const generation = `SELECT event_id FROM credential_mapping_repair_generations
	WHERE org_id = ?1 AND package_id = ?2`

type Decision = { decided_at: string; credential_refs_json: string | null }
type AuditRow = {
	id: string
	created_at: string
	actor_user_id: string | null
	result: string
	details_json: string | null
}

function readMappingEvent(row: AuditRow) {
	if (!row.details_json)
		throw new McpCallerError('Mapping audit details are unavailable.')
	let details: unknown
	try {
		details = JSON.parse(row.details_json)
	} catch {
		throw new McpCallerError('Mapping audit details are malformed.')
	}
	if (
		!details ||
		typeof details !== 'object' ||
		!('needKey' in details) ||
		typeof details.needKey !== 'string' ||
		!details.needKey
	)
		throw new McpCallerError(
			'Mapping audit history contains an unidentifiable event.',
		)
	return details as Record<string, unknown> & { needKey: string }
}

function replayChangedDecision(
	rows: Array<AuditRow>,
	needKey: string,
	current: Decision,
) {
	let source: string | null = null
	const replay: { latest: Decision | null } = { latest: null }
	for (const row of rows.sort((a, b) =>
		b.created_at.localeCompare(a.created_at),
	)) {
		const details = readMappingEvent(row)
		if (details.needKey !== needKey) continue
		const time = Date.parse(row.created_at)
		if (
			row.result !== 'success' ||
			!Number.isFinite(time) ||
			new Date(time).toISOString() !== row.created_at
		)
			throw new McpCallerError(
				'Mapping audit history contains an unverifiable event.',
			)
		if (
			details.reason === 'legacy_migration_grandfathered' &&
			row.actor_user_id === null &&
			typeof details.baselineCommit === 'string' &&
			details.baselineCommit.length > 0 &&
			typeof details.servingCommit === 'string' &&
			details.servingCommit.length > 0 &&
			details.baselineCommit !== details.servingCommit &&
			!('afterCredentialIds' in details)
		) {
			if (row.created_at === current.decided_at) {
				if (source)
					throw new McpCallerError(
						'System source of the decision is ambiguous.',
					)
				source = row.id
			}
			continue
		}
		const after = details.afterCredentialIds
		if (after === null || (Array.isArray(after) && after.length === 0)) continue
		if (
			!Array.isArray(after) ||
			!after.every((id) => typeof id === 'string' && id)
		)
			throw new McpCallerError(
				'Mapping audit history contains an unverifiable change.',
			)
		const refs = JSON.stringify(after)
		if (row.created_at >= current.decided_at)
			throw new McpCallerError(
				'The decision is not uniquely attributable to a system event.',
			)
		const latest = replay.latest
		if (
			latest?.decided_at === row.created_at &&
			latest.credential_refs_json !== refs
		)
			throw new McpCallerError('Latest mapping change is ambiguous.')
		if (!latest)
			replay.latest = { decided_at: row.created_at, credential_refs_json: refs }
	}
	if (!source)
		throw new McpCallerError('No exact system audit source for the decision.')
	return { source, latest: replay.latest }
}

export async function repairCredentialMappingHistory(input: {
	env: Env
	orgId: string
	packageId: string
	needKey: string
	dryRun: boolean
	actor: Pick<
		OrgAuditWriter,
		'actorUserId' | 'actorUsername' | 'credentialId' | 'credentialKind'
	>
}) {
	const { env, orgId, packageId, needKey, dryRun, actor } = input
	const db = env.APP_DB
	const snapshot = await db
		.prepare(`
		SELECT (${coverage}) AS complete_at, (${generation}) AS generation,
			EXISTS (${pending}) AS pending, d.decided_at, d.credential_refs_json
		FROM (${live}) p
		LEFT JOIN credential_mapping_decisions d ON d.org_id = ?1 AND d.package_id = ?2
			AND d.need_key = ?3 AND d.kind = 'changed'`)
		.bind(orgId, packageId, needKey)
		.first<{
			complete_at: string | null
			generation: string | null
			pending: number
			decided_at: string | null
			credential_refs_json: string | null
		}>()
	if (!snapshot?.complete_at || snapshot.pending)
		throw new McpCallerError(
			'Complete and fully delivered mapping audit history is required.',
		)
	if (!snapshot.decided_at)
		return {
			dryRun,
			repair: 'none' as const,
			applied: false,
			systemEventId: null,
			restoredDecisionAt: null,
		}
	if (!env.AUDIT_DB)
		throw new McpCallerError('Mapping audit history is unavailable.')
	const { results } = await env.AUDIT_DB.prepare(`
		SELECT id, created_at, actor_user_id, result,
			CASE WHEN length(CAST(details_json AS BLOB)) <= ?3 THEN details_json END AS details_json
		FROM org_audit_events INDEXED BY idx_org_audit_package_mapping_history
		WHERE org_id = ?1 AND resource_id = ?2
			AND action = 'credential.mapping.update' AND resource_type = 'package'
		LIMIT ?4`)
		.bind(orgId, packageId, maxEventBytes, maxEvents + 1)
		.all<AuditRow>()
	if (results.length > maxEvents)
		throw new McpCallerError('Mapping audit history exceeds the repair limit.')
	const { source, latest } = replayChangedDecision(results, needKey, {
		...snapshot,
		decided_at: snapshot.decided_at,
	})
	const result = {
		dryRun,
		repair: latest ? ('restore' as const) : ('delete' as const),
		applied: false,
		systemEventId: source,
		restoredDecisionAt: latest?.decided_at ?? null,
	}
	if (dryRun) return result

	const audit = planOrgAuditOutbox(actor, {
		orgId,
		action: 'admin.credential_mapping.history_repair',
		resourceType: 'package',
		resourceId: packageId,
		details: {
			needKey,
			systemEventId: source,
			previousDecisionAt: snapshot.decided_at,
			restoredDecisionAt: result.restoredDecisionAt,
		},
	})
	const guard = `WHERE org_id = ?1 AND package_id = ?2 AND need_key = ?3
		AND kind = 'changed' AND decided_at = ?4 AND credential_refs_json IS ?5
		AND (${coverage}) = ?6 AND (${generation}) IS ?7
		AND NOT EXISTS (${pending}) AND EXISTS (${live})`
	const update = db
		.prepare(
			latest
				? `UPDATE credential_mapping_decisions SET decided_at = ?8, credential_refs_json = ?9 ${guard}`
				: `DELETE FROM credential_mapping_decisions ${guard}`,
		)
		.bind(
			orgId,
			packageId,
			needKey,
			snapshot.decided_at,
			snapshot.credential_refs_json,
			snapshot.complete_at,
			snapshot.generation,
			...(latest ? [latest.decided_at, latest.credential_refs_json] : []),
		)
	const [changed] = await db.batch([
		update,
		orgAuditOutboxInsertStatement(db, audit, { onlyIfChanged: true }),
	])
	if (changed?.meta.changes !== 1)
		throw new McpCallerError(
			'Mapping history changed during repair; no decision was modified.',
		)
	return { ...result, applied: true }
}
