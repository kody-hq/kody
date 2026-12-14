import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'

/**
 * Storage and usage billing key for a caller.
 *
 * Org-owned rows, Durable Object names, secret AAD, Vectorize metadata, and
 * usage rollups use `request.org.id`. Callers must carry a derived
 * `RequestContext`; do not fall back to person ids or empty strings.
 * Do not add another resolver: background identity still goes through
 * `resolveBackgroundMcpUser`.
 */
export function ownerIdFromCaller(caller: {
	request: { org: { id: OwnerId } }
}): OwnerId {
	return caller.request.org.id
}

/**
 * Email to pair with `ownerId` for entitlement lookup. Plan resolution
 * requires email and stable id to name one users row, so a team member's
 * email against the team org id would resolve Free. Only the caller's
 * personal org gets the email; other orgs resolve by id. Without a stamped
 * personal org id there is no proof the owner is personal (a converted org
 * keeps its founder's person id), so the plan resolves by id.
 */
export function entitlementEmailForOwner(
	caller: {
		user?: {
			userId: PersonId
			email: string
			personalOrgId?: OwnerId | null
		} | null
	},
	ownerId: OwnerId,
): string | null {
	const user = caller.user
	if (!user?.personalOrgId) return null
	return ownerId === user.personalOrgId ? user.email : null
}
