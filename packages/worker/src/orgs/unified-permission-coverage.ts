import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'

export const credentialPreflightBlockerSql = `EXISTS (
	SELECT 1 FROM unified_permission_schedule_writes w WHERE w.org_id = o.id
) OR EXISTS (
	SELECT 1 FROM enablements e
	LEFT JOIN unified_permission_credential_preflight p
		ON p.org_id = e.org_id AND p.enablement_id = e.id
		AND p.access_epoch = o.access_epoch
	WHERE e.org_id = o.id AND e.state <> 'off'
		AND (p.inventory_verified IS NULL OR p.inventory_verified = 0 OR p.unresolved > 0)
) OR EXISTS (
	SELECT 1 FROM grants g
	WHERE g.org_id = o.id AND g.resource_type = 'credential'
		AND g.backfill_source = 'unified-resource-permissions'
		AND g.created_by_user_id <> 'migration' AND g.deleted_at IS NULL
)`

export function newOrgPermissionCoverageStatement(
	db: D1Database,
	orgId: string,
	now: string,
) {
	return db
		.prepare(
			`INSERT INTO unified_permission_coverage
		(org_id, verified_at, verified_epoch, activated_at)
		SELECT id, ?1, access_epoch, ?1 FROM orgs WHERE id = ?2`,
		)
		.bind(now, orgId)
}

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
				SELECT 1 FROM orgs o WHERE o.id = unified_permission_coverage.org_id
				AND o.access_epoch = verified_epoch
				${andActiveOrgSql('o')}
				AND NOT (${credentialPreflightBlockerSql})
			)
			RETURNING org_id`,
		)
		.bind(now, input.orgId ?? null)
		.all<{ org_id: string }>()
	return { activated: result.results.length }
}

export async function readUnifiedPermissionCoverage(input: {
	db: D1Database
	orgId?: string
}) {
	const coverage = await input.db
		.prepare(
			`SELECT count(*) AS total,
				count(*) FILTER (WHERE c.activated_at IS NOT NULL OR (
					c.verified_epoch = o.access_epoch AND NOT (${credentialPreflightBlockerSql})
				)) AS verified,
				count(c.activated_at) AS activated,
				count(*) FILTER (WHERE c.activated_at IS NULL) AS legacy
			FROM orgs o LEFT JOIN unified_permission_coverage c ON c.org_id = o.id
			WHERE (?1 IS NULL OR o.id = ?1) ${andActiveOrgSql('o')}`,
		)
		.bind(input.orgId ?? null)
		.first<{
			total: number
			verified: number
			activated: number
			legacy: number
		}>()
	const preflight = await input.db
		.prepare(`SELECT
		coalesce(sum(p.observed_granted), 0) AS observedGranted,
		coalesce(sum(p.configured_unobserved), 0) AS configuredUnobserved,
		coalesce(sum(p.member_dependency), 0) AS memberAffectedAutomations,
		count(*) FILTER (WHERE p.inventory_verified IS NULL
			OR p.inventory_verified = 0 OR (c.activated_at IS NULL AND p.access_epoch <> o.access_epoch))
			AS unverifiedAutomations,
		coalesce(sum(p.unresolved), 0) AS unresolved
		FROM orgs o JOIN enablements e ON e.org_id = o.id AND e.state <> 'off'
		LEFT JOIN unified_permission_credential_preflight p ON p.org_id = e.org_id AND p.enablement_id = e.id
		LEFT JOIN unified_permission_coverage c ON c.org_id = o.id
		WHERE (?1 IS NULL OR o.id = ?1) ${andActiveOrgSql('o')}`)
		.bind(input.orgId ?? null)
		.first<{
			observedGranted: number
			configuredUnobserved: number
			memberAffectedAutomations: number
			unverifiedAutomations: number
			unresolved: number
		}>()
	return {
		...(coverage ?? { total: 0, verified: 0, activated: 0, legacy: 0 }),
		preflight,
	}
}
