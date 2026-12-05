export async function seedActivatedPermissionCoverage(
	db: D1Database,
	orgId: string,
) {
	const at = '2026-01-01T00:00:00.000Z'
	const result = await db
		.prepare(`INSERT INTO unified_permission_coverage
		(org_id, verified_at, verified_epoch, activated_at)
		SELECT id, ?1, access_epoch, ?1 FROM orgs WHERE id = ?2`)
		.bind(at, orgId)
		.run()
	if (!result.meta.changes) throw new Error(`Missing test org: ${orgId}`)
}
