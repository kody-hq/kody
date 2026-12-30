import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	approvalBundleTtlMs,
	approvalBundleMaxItems,
	approvalItemKey,
	parseApprovalItemKey,
	type ApprovalItemRef,
} from '#universal/approval-bundles.ts'

export type ApprovalBundleRecord = {
	id: string
	orgId: string
	personUserId: string
	agentCredentialKind: string | null
	agentCredentialId: string | null
	note: string | null
	items: Array<ApprovalItemRef>
	createdAt: string
}

export type ApprovalBundleDecisionRecord = {
	itemKey: string
	decision: 'approved' | 'denied'
	decidedByUserId: string
	decidedAt: string
}

function readItems(value: unknown): Array<ApprovalItemRef> {
	const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : null
	if (
		!Array.isArray(parsed) ||
		!parsed.length ||
		parsed.length > approvalBundleMaxItems
	)
		throw new Error('Invalid approval bundle')
	const seen = new Set<string>()
	return parsed.map((entry) => {
		const ref = typeof entry === 'string' ? parseApprovalItemKey(entry) : null
		if (!ref || seen.has(approvalItemKey(ref)))
			throw new Error('Invalid approval item')
		seen.add(approvalItemKey(ref))
		return ref
	})
}

function mapBundleRow(row: Record<string, unknown>): ApprovalBundleRecord {
	const text = (key: string) => (row[key] == null ? null : String(row[key]))
	return {
		id: String(row['id']),
		orgId: String(row['org_id']),
		personUserId: String(row['person_user_id']),
		agentCredentialKind: text('agent_credential_kind'),
		agentCredentialId: text('agent_credential_id'),
		note: text('note'),
		items: readItems(row['items_json']),
		createdAt: String(row['created_at']),
	}
}

/** The new bundle and the statement that stores it, for an audited batch. */
export function planApprovalBundleInsert(
	db: D1Database,
	input: Omit<ApprovalBundleRecord, 'id' | 'createdAt'> & {
		id?: string
		createdAt?: string
	},
): { record: ApprovalBundleRecord; statement: D1PreparedStatement } {
	const record: ApprovalBundleRecord = {
		...input,
		id: input.id ?? crypto.randomUUID(),
		createdAt: input.createdAt ?? new Date().toISOString(),
	}
	const statement = db
		.prepare(
			`INSERT INTO approval_bundles (
				id, org_id, person_user_id, agent_credential_kind,
				agent_credential_id, note, items_json, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			record.id,
			record.orgId,
			record.personUserId,
			record.agentCredentialKind,
			record.agentCredentialId,
			record.note,
			JSON.stringify(record.items.map(approvalItemKey)),
			record.createdAt,
		)
	return { record, statement }
}

const approvalLinksPageSize = 10

/** Recent review links for the same person, workspace, and expiry window as the bundle. */
export async function listApprovalLinksForPerson(
	db: D1Database,
	input: {
		orgId: string
		personUserId: string
		now?: Date
		before?: { createdAt: string; id: string } | null
	},
) {
	const cutoff = new Date(
		(input.now?.getTime() ?? Date.now()) - approvalBundleTtlMs,
	)
	const { before } = input
	const { results } = await db
		.prepare(
			`SELECT id, note, created_at AS createdAt
			FROM approval_bundles
			WHERE org_id = ? AND person_user_id = ? AND created_at > ?
				${before ? 'AND (created_at, id) < (?, ?)' : ''}
			ORDER BY created_at DESC, id DESC LIMIT ?`,
		)
		.bind(
			input.orgId,
			input.personUserId,
			cutoff.toISOString(),
			...(before ? [before.createdAt, before.id] : []),
			approvalLinksPageSize + 1,
		)
		.all<{ id: string; note: string | null; createdAt: string }>()
	const links = results.slice(0, approvalLinksPageSize)
	const last = links.at(-1)
	return {
		links,
		nextCursor:
			last && results.length > links.length
				? { createdAt: last.createdAt, id: last.id }
				: null,
	}
}

/** The bundle when it belongs to this person in this org; null otherwise. */
export async function getApprovalBundleForPerson(
	db: D1Database,
	input: { id: string; orgId: string; personUserId: string },
): Promise<ApprovalBundleRecord | null> {
	const row = await db
		.prepare(
			`SELECT id, org_id, person_user_id, agent_credential_kind,
				agent_credential_id, note, items_json, created_at
			FROM approval_bundles
			WHERE id = ? AND org_id = ? AND person_user_id = ?
			LIMIT 1`,
		)
		.bind(input.id, input.orgId, input.personUserId)
		.first<Record<string, unknown>>()
	return row ? mapBundleRow(row) : null
}

export async function listApprovalBundleDecisions(
	db: D1Database,
	bundleId: string,
): Promise<Map<string, ApprovalBundleDecisionRecord>> {
	const { results } = await db
		.prepare(
			`SELECT item_key, decision, decided_by_user_id, decided_at
			FROM approval_bundle_decisions
			WHERE bundle_id = ? AND finalized_at IS NOT NULL`,
		)
		.bind(bundleId)
		.all<Record<string, unknown>>()
	return new Map(
		(results ?? []).map((row) => [
			String(row['item_key']),
			{
				itemKey: String(row['item_key']),
				decision: row['decision'] === 'denied' ? 'denied' : 'approved',
				decidedByUserId: String(row['decided_by_user_id']),
				decidedAt: String(row['decided_at']),
			},
		]),
	)
}

type DecisionClaim = {
	bundleId: string
	itemKey: string
	decision: 'approved' | 'denied'
	decidedByUserId: string
	decidedAt: string
}

/**
 * How long an unfinalized claim blocks competing bundle decisions.
 * A request may take a new claim after this interval, even if the earlier
 * request is still running.
 */
export const approvalBundleClaimLeaseMs = 10 * 60_000

/** A live claim on the same item from another bundle in the org. */
const liveClaimElsewhere = `EXISTS (
	SELECT 1 FROM approval_bundles other
	JOIN approval_bundle_decisions claim
		ON claim.bundle_id = other.id AND claim.item_key = ?
	WHERE other.org_id = ? AND other.id <> ?
		AND claim.finalized_at IS NULL AND claim.decided_at >= ?
)`

/**
 * Claims an item before its approve or deny runs. A live claim blocks other
 * claims for the same item key in the org.
 *
 * An unfinalized claim in this bundle can be replaced after its lease expires.
 * A retry with the same unique lease timestamp can recover a lost claim response.
 * Returns false for a finalized decision in this bundle or a competing live
 * claim.
 */
export async function claimApprovalBundleDecision(
	db: D1Database,
	claim: DecisionClaim & { orgId: string },
): Promise<boolean> {
	const leaseCutoff = new Date(
		Date.parse(claim.decidedAt) - approvalBundleClaimLeaseMs,
	).toISOString()
	const elsewhere = [claim.itemKey, claim.orgId, claim.bundleId, leaseCutoff]
	const inserted = await db
		.prepare(
			`INSERT OR IGNORE INTO approval_bundle_decisions (
				bundle_id, item_key, decision, decided_by_user_id, decided_at
			)
			SELECT ?, ?, ?, ?, ? WHERE NOT ${liveClaimElsewhere}`,
		)
		.bind(
			claim.bundleId,
			claim.itemKey,
			claim.decision,
			claim.decidedByUserId,
			claim.decidedAt,
			...elsewhere,
		)
		.run()
	if ((inserted.meta?.changes ?? 0) > 0) return true
	const takenOver = await db
		.prepare(
			`UPDATE approval_bundle_decisions
			SET decision = ?, decided_by_user_id = ?, decided_at = ?
			WHERE bundle_id = ? AND item_key = ? AND finalized_at IS NULL
				AND (decided_at < ? OR (decided_at = ? AND decision = ? AND decided_by_user_id = ?))
				AND NOT ${liveClaimElsewhere}`,
		)
		.bind(
			claim.decision,
			claim.decidedByUserId,
			claim.decidedAt,
			claim.bundleId,
			claim.itemKey,
			leaseCutoff,
			claim.decidedAt,
			claim.decision,
			claim.decidedByUserId,
			...elsewhere,
		)
		.run()
	return (takenOver.meta?.changes ?? 0) > 0
}

/** Gives back a claim whose approve or deny did not happen. */
export async function releaseApprovalBundleDecision(
	db: D1Database,
	claim: DecisionClaim,
) {
	await db
		.prepare(
			`DELETE FROM approval_bundle_decisions
			WHERE bundle_id = ? AND item_key = ? AND decided_at = ?
				AND finalized_at IS NULL`,
		)
		.bind(claim.bundleId, claim.itemKey, claim.decidedAt)
		.run()
}

/**
 * Prepares finalization after the action succeeds. The update matches only the
 * original unfinalized claim. The caller batches it with the audit outbox row.
 */
export function finalizeApprovalBundleDecisionStatement(
	db: D1Database,
	claim: DecisionClaim,
	finalizedAt: string,
): D1PreparedStatement {
	return db
		.prepare(
			`UPDATE approval_bundle_decisions SET finalized_at = ?
			WHERE bundle_id = ? AND item_key = ? AND decided_at = ?
				AND finalized_at IS NULL`,
		)
		.bind(finalizedAt, claim.bundleId, claim.itemKey, claim.decidedAt)
}

/** A member leaving an org takes the bundles made for them there. */
export async function deleteApprovalBundlesForMember(input: {
	db: D1Database
	orgId: string
	personId: string
}) {
	await input.db
		.prepare(
			`DELETE FROM approval_bundle_decisions WHERE bundle_id IN (
				SELECT id FROM approval_bundles WHERE org_id = ? AND person_user_id = ?
			)`,
		)
		.bind(input.orgId, input.personId)
		.run()
	const result = await input.db
		.prepare(
			`DELETE FROM approval_bundles WHERE org_id = ? AND person_user_id = ?`,
		)
		.bind(input.orgId, input.personId)
		.run()
	return result.meta?.changes ?? 0
}

/**
 * Finds imports between the requested packages using their current published
 * artifacts. Each pair points from the dependent to its dependency.
 */
export async function listPackageDependencyEdges(
	db: D1Database,
	input: { ownerUserId: string; packageIds: ReadonlyArray<string> },
): Promise<Array<{ dependent: string; dependency: string }>> {
	if (input.packageIds.length < 2) return []
	const ids = JSON.stringify(input.packageIds)
	const result = await db
		.prepare(
			`SELECT DISTINCT dependent.id AS dependent, dependency.id AS dependency
			FROM published_bundle_artifacts AS artifact
			JOIN entity_sources AS source
				ON source.id = artifact.source_id
				AND source.user_id = artifact.user_id
				AND source.entity_kind = 'package'
				AND source.published_commit = artifact.published_commit
			JOIN saved_packages AS dependent
				ON dependent.id = source.entity_id
				AND dependent.user_id = artifact.user_id
			JOIN json_each(artifact.dependencies_json) AS imported
			JOIN saved_packages AS dependency
				ON dependency.source_id = json_extract(imported.value, '$.sourceId')
				AND dependency.user_id = artifact.user_id
			WHERE artifact.user_id = ?
				AND dependent.id IN (SELECT value FROM json_each(?))
				AND dependency.id IN (SELECT value FROM json_each(?))
				AND dependency.id <> dependent.id
				${andLiveDeletedAtSql('source')}${andLiveDeletedAtSql('dependent')}${andLiveDeletedAtSql('dependency')}`,
		)
		.bind(input.ownerUserId, ids, ids)
		.all<{ dependent: string; dependency: string }>()
	return result.results ?? []
}

/** Routing only. The decision still checks the live item and its permissions. */
export async function approvalPackageIds(
	db: D1Database,
	bundle: ApprovalBundleRecord,
) {
	const requests: Array<string> = []
	const proposals: Array<string> = []
	const ids = new Map<string, string>()
	for (const ref of bundle.items) {
		if (ref.type === 'publish') requests.push(ref.requestId)
		if (ref.type === 'credential-picks') proposals.push(ref.proposalId)
	}
	if (requests.length || proposals.length) {
		const rows = await db
			.prepare(`SELECT 'publish:' || id AS item_key, package_id
				FROM package_approval_requests WHERE owner_user_id = ?
				AND id IN (SELECT value FROM json_each(?))
				UNION ALL
				SELECT 'credential-picks:' || id AS item_key, package_id
				FROM credential_mapping_proposals WHERE org_id = ? AND person_user_id = ?
				AND id IN (SELECT value FROM json_each(?))`)
			.bind(
				bundle.orgId,
				JSON.stringify(requests),
				bundle.orgId,
				bundle.personUserId,
				JSON.stringify(proposals),
			)
			.all<{ item_key: string; package_id: string }>()
		for (const row of rows.results) ids.set(row.item_key, row.package_id)
	}
	return ids
}
