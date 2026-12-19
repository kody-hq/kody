import {
	readOrgAccessClaim,
	readOrgAccessVersion,
	type OrgAccessClaim,
} from './oauth-grant.ts'

// Capture before checking the live bindings offered by a new consent.
export async function readOrgAccessLifecycleVersion(db: D1Database) {
	const row = await db
		.prepare('SELECT MAX(version) AS version FROM oauth_org_access_lifecycle')
		.first<{ version: number | null }>()
	return row?.version ?? 0
}

export async function readEffectiveOrgAccess(
	db: D1Database,
	personId: string,
	grant: unknown,
): Promise<OrgAccessClaim | null> {
	const claim = readOrgAccessClaim(grant)
	if (claim?.mode !== 'selected') return claim
	const version = readOrgAccessVersion(grant)
	if (version === null) return null
	const { results } = await db
		.prepare(
			`SELECT org_id, replacement_org_id FROM oauth_org_access_lifecycle
			 WHERE person_id = ? AND version > ?
			 ORDER BY version`,
		)
		.bind(personId, version)
		.all<{ org_id: string; replacement_org_id: string | null }>()
	const orgIds = new Set(claim.orgIds)
	for (const row of results) {
		if (orgIds.delete(row.org_id) && row.replacement_org_id)
			orgIds.add(row.replacement_org_id)
	}
	return { mode: 'selected', orgIds: [...orgIds] }
}
