import type {
	OrgGrantResourceType,
	OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'

/**
 * Recognize `loadOrgBindingForPerson` / `loadOrgBindingForOrg` membership
 * SELECTs so D1 stubs can return a live personal-org row.
 */
export function isOrgBindingMembershipQuery(normalizedQuery: string) {
	return (
		(normalizedQuery.includes('from org_memberships') ||
			normalizedQuery.includes('join org_memberships')) &&
		(normalizedQuery.includes('inner join orgs') ||
			normalizedQuery.includes('join orgs'))
	)
}

/** Recognize the `isOrgActive` SELECT. */
export function isActiveOrgQuery(normalizedQuery: string) {
	return normalizedQuery.startsWith('select 1 as ok from orgs o where o.id = ?')
}

export function mockPersonalOrgBindingRow(
	personId: string,
	slug: string | null = null,
) {
	return {
		org_id: personId,
		org_slug: slug,
		role: 'owner' as const,
	}
}

type FixtureGrant = {
	resourceType?: OrgGrantResourceType
	resourceId: string
	permission: OrgPermission
}

export function fixtureAccessRows(
	query: string,
	params: ReadonlyArray<unknown>,
	orgId: string,
	grants: Iterable<FixtureGrant>,
	coverageActivated = false,
) {
	if (
		query.startsWith('select orgs.id, orgs.access_epoch,') &&
		params.includes(orgId)
	) {
		return [
			{
				id: orgId,
				access_epoch: 1,
				activated_at: coverageActivated ? '2026-01-01T00:00:00.000Z' : null,
			},
		]
	}
	if (
		query.includes('from grants g inner join grant_permissions gp') &&
		params[0] === orgId &&
		params[1] === orgId
	) {
		return [...grants].map((grant) => ({
			org_id: orgId,
			resource_type: grant.resourceType ?? 'credential',
			resource_id: grant.resourceId,
			permission: grant.permission,
			expires_at: null,
		}))
	}
	return []
}

/** D1 stub for personal-org binding and explicit grants supplied by the test. */
export function personalOrgAccessD1(input?: {
	orgId: string
	grants?: Iterable<FixtureGrant>
	coverageActivated?: boolean
}): D1Database {
	return {
		prepare(query: string) {
			const normalizedQuery = query.replace(/\s+/g, ' ').trim().toLowerCase()
			return {
				async all() {
					return { results: [], meta: { changes: 0 } }
				},
				bind(...params: Array<unknown>) {
					return {
						async first() {
							if (isActiveOrgQuery(normalizedQuery)) return { ok: 1 }
							// orgBindingForOrgStatements binds (personId, orgId);
							// orgBindingForPersonStatement binds only personId.
							// Prefer the org id when present so distinct personal
							// orgs stub org_id correctly.
							return isOrgBindingMembershipQuery(normalizedQuery)
								? mockPersonalOrgBindingRow(
										String(params[1] ?? params[0] ?? ''),
									)
								: null
						},
						async all() {
							return {
								results: input
									? fixtureAccessRows(
											normalizedQuery,
											params,
											input.orgId,
											input.grants ?? [],
											input.coverageActivated,
										)
									: [],
								meta: { changes: 0 },
							}
						},
						async run() {
							return { meta: { changes: 0 } }
						},
					}
				},
			}
		},
	} as unknown as D1Database
}
