import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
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

const readItems = Effect.fn('approval-bundles/repo.readItems')(function* (
	value: unknown,
): Effect.fn.Return<Array<ApprovalItemRef>, unknown> {
	if (typeof value !== 'string') return []
	return yield* Effect.gen(function* () {
		const parsed: unknown = JSON.parse(value)
		if (!Array.isArray(parsed)) return []
		return parsed.flatMap((entry) => {
			const ref = typeof entry === 'string' ? parseApprovalItemKey(entry) : null
			return ref ? [ref] : []
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				void cause

				return []
			}),
		),
	)
})

const mapBundleRow = Effect.fn('approval-bundles/repo.mapBundleRow')(function* (
	row: Record<string, unknown>,
): Effect.fn.Return<ApprovalBundleRecord, unknown> {
	const text = (key: string) => (row[key] == null ? null : String(row[key]))
	return {
		id: String(row['id']),
		orgId: String(row['org_id']),
		personUserId: String(row['person_user_id']),
		agentCredentialKind: text('agent_credential_kind'),
		agentCredentialId: text('agent_credential_id'),
		note: text('note'),
		items: yield* readItems(row['items_json']),
		createdAt: String(row['created_at']),
	}
})

/** The new bundle and the statement that stores it, for an audited batch. */
export const planApprovalBundleInsert = Effect.fn(
	'approval-bundles/repo.planApprovalBundleInsert',
)(function* (
	db: D1Database,
	input: Omit<ApprovalBundleRecord, 'id' | 'createdAt'> & {
		id?: string
		createdAt?: string
	},
): Effect.fn.Return<
	{ record: ApprovalBundleRecord; statement: D1PreparedStatement },
	unknown
> {
	const record: ApprovalBundleRecord = {
		...input,
		id: input.id ?? crypto.randomUUID(),
		createdAt:
			input.createdAt ?? new Date(yield* Clock.currentTimeMillis).toISOString(),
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
})

/** The bundle when it belongs to this person in this org; null otherwise. */
export const getApprovalBundleForPerson = Effect.fn(
	'approval-bundles/repo.getApprovalBundleForPerson',
)(function* (
	db: D1Database,
	input: { id: string; orgId: string; personUserId: string },
): Effect.fn.Return<ApprovalBundleRecord | null, unknown> {
	const row = yield* d1(
		'approval-bundles/repo.getApprovalBundleForPerson.first',
		() =>
			db
				.prepare(
					`SELECT id, org_id, person_user_id, agent_credential_kind,
				agent_credential_id, note, items_json, created_at
			FROM approval_bundles
			WHERE id = ? AND org_id = ? AND person_user_id = ?
			LIMIT 1`,
				)
				.bind(input.id, input.orgId, input.personUserId)
				.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return row ? yield* mapBundleRow(row) : null
})

export const listApprovalBundleDecisions = Effect.fn(
	'approval-bundles/repo.listApprovalBundleDecisions',
)(function* (
	db: D1Database,
	bundleId: string,
): Effect.fn.Return<Map<string, ApprovalBundleDecisionRecord>, unknown> {
	const { results } = yield* d1(
		'approval-bundles/repo.listApprovalBundleDecisions.all',
		() =>
			db
				.prepare(
					`SELECT item_key, decision, decided_by_user_id, decided_at
			FROM approval_bundle_decisions
			WHERE bundle_id = ? AND finalized_at IS NOT NULL`,
				)
				.bind(bundleId)
				.all<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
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
})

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
 * Returns false for a finalized decision in this bundle or a competing live
 * claim.
 */
export const claimApprovalBundleDecision = Effect.fn(
	'approval-bundles/repo.claimApprovalBundleDecision',
)(function* (
	db: D1Database,
	claim: DecisionClaim & { orgId: string },
): Effect.fn.Return<boolean, unknown> {
	const leaseCutoff = new Date(
		Date.parse(claim.decidedAt) - approvalBundleClaimLeaseMs,
	).toISOString()
	const elsewhere = [claim.itemKey, claim.orgId, claim.bundleId, leaseCutoff]
	const inserted = yield* d1(
		'approval-bundles/repo.claimApprovalBundleDecision.run',
		() =>
			db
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
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((inserted.meta?.changes ?? 0) > 0) return true
	const takenOver = yield* d1(
		'approval-bundles/repo.claimApprovalBundleDecision.run',
		() =>
			db
				.prepare(
					`UPDATE approval_bundle_decisions
			SET decision = ?, decided_by_user_id = ?, decided_at = ?
			WHERE bundle_id = ? AND item_key = ? AND finalized_at IS NULL
				AND decided_at < ? AND NOT ${liveClaimElsewhere}`,
				)
				.bind(
					claim.decision,
					claim.decidedByUserId,
					claim.decidedAt,
					claim.bundleId,
					claim.itemKey,
					leaseCutoff,
					...elsewhere,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return (takenOver.meta?.changes ?? 0) > 0
})

/** Gives back a claim whose approve or deny did not happen. */
export const releaseApprovalBundleDecision = Effect.fn(
	'approval-bundles/repo.releaseApprovalBundleDecision',
)(function* (db: D1Database, claim: DecisionClaim) {
	yield* d1('approval-bundles/repo.releaseApprovalBundleDecision.run', () =>
		db
			.prepare(
				`DELETE FROM approval_bundle_decisions
			WHERE bundle_id = ? AND item_key = ? AND decided_at = ?
				AND finalized_at IS NULL`,
			)
			.bind(claim.bundleId, claim.itemKey, claim.decidedAt)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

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
export const deleteApprovalBundlesForMember = Effect.fn(
	'approval-bundles/repo.deleteApprovalBundlesForMember',
)(function* (input: { db: D1Database; orgId: string; personId: string }) {
	yield* d1('approval-bundles/repo.deleteApprovalBundlesForMember.run', () =>
		input.db
			.prepare(
				`DELETE FROM approval_bundle_decisions WHERE bundle_id IN (
				SELECT id FROM approval_bundles WHERE org_id = ? AND person_user_id = ?
			)`,
			)
			.bind(input.orgId, input.personId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	const result = yield* d1(
		'approval-bundles/repo.deleteApprovalBundlesForMember.run',
		() =>
			input.db
				.prepare(
					`DELETE FROM approval_bundles WHERE org_id = ? AND person_user_id = ?`,
				)
				.bind(input.orgId, input.personId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return result.meta?.changes ?? 0
})

/**
 * Finds imports between the requested packages using their current published
 * artifacts. Each pair points from the dependent to its dependency.
 */
export const listPackageDependencyEdges = Effect.fn(
	'approval-bundles/repo.listPackageDependencyEdges',
)(function* (
	db: D1Database,
	input: { ownerUserId: string; packageIds: ReadonlyArray<string> },
): Effect.fn.Return<Array<{ dependent: string; dependency: string }>, unknown> {
	if (input.packageIds.length < 2) return []
	const ids = JSON.stringify(input.packageIds)
	const result = yield* d1(
		'approval-bundles/repo.listPackageDependencyEdges.all',
		() =>
			db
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
				.all<{ dependent: string; dependency: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return result.results ?? []
})
