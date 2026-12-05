import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'

export function verifiedUnifiedPermissionCoverageStatement(input: {
	db: D1Database
	orgId: string
	epoch: number
	verifiedAt: string
	checkpoint?: { workflowId: string; sequence: number }
}) {
	return input.db
		.prepare(
			`INSERT INTO unified_permission_coverage (org_id, verified_at, verified_epoch)
			SELECT id, ?, access_epoch FROM orgs o WHERE id = ? AND access_epoch = ?
			${andActiveOrgSql('o')}
			${
				input.checkpoint
					? `AND EXISTS (
				SELECT 1 FROM unified_permission_backfill_ledger l
				WHERE l.org_id = o.id AND l.workflow_id = ? AND l.sequence = ?
				AND l.phase = 'verify' AND l.failed_at IS NULL
			) AND NOT EXISTS (
				SELECT 1 FROM unified_permission_backfill_inventory i
				WHERE i.org_id = o.id AND i.identity_conflict = 1
			)`
					: ''
			}
			ON CONFLICT (org_id) DO UPDATE SET verified_at = excluded.verified_at,
				verified_epoch = excluded.verified_epoch
			WHERE unified_permission_coverage.activated_at IS NULL`,
		)
		.bind(
			input.verifiedAt,
			input.orgId,
			input.epoch,
			...(input.checkpoint
				? [input.checkpoint.workflowId, input.checkpoint.sequence]
				: []),
		)
}

export async function recordVerifiedUnifiedPermissionCoverage(
	input: Parameters<typeof verifiedUnifiedPermissionCoverageStatement>[0],
) {
	const result = await verifiedUnifiedPermissionCoverageStatement(input).run()
	return (result.meta.changes ?? 0) > 0
}

export async function activateVerifiedUnifiedPermissionCoverage(input: {
	db: D1Database
	orgId?: string
}) {
	const now = new Date().toISOString()
	const result = await input.db
		.prepare(
			`UPDATE unified_permission_coverage
			SET activated_at = ?1
			WHERE activated_at IS NULL AND (?2 IS NULL OR org_id = ?2)
			AND EXISTS (
				SELECT 1 FROM orgs o WHERE o.id = org_id AND o.access_epoch = verified_epoch
				${andActiveOrgSql('o')}
			)`,
		)
		.bind(now, input.orgId ?? null)
		.run()
	return { activated: result.meta.changes ?? 0 }
}

export async function readUnifiedPermissionCoverage(input: {
	db: D1Database
	orgId?: string
}) {
	const coverage = await input.db
		.prepare(
			`SELECT count(*) AS total,
				count(*) FILTER (WHERE c.activated_at IS NOT NULL OR c.verified_epoch = o.access_epoch) AS verified,
				count(c.activated_at) AS activated
			FROM orgs o LEFT JOIN unified_permission_coverage c ON c.org_id = o.id
			WHERE (?1 IS NULL OR o.id = ?1) ${andActiveOrgSql('o')}`,
		)
		.bind(input.orgId ?? null)
		.first<{ total: number; verified: number; activated: number }>()
	return coverage ?? { total: 0, verified: 0, activated: 0 }
}
