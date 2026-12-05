export async function markFixtureOrgPreCutover(db: D1Database, orgId: string) {
	await db
		.prepare('DELETE FROM unified_permission_coverage WHERE org_id = ?')
		.bind(orgId)
		.run()
}
