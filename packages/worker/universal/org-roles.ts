import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'

/**
 * Client-safe role vocabulary: labels, parsing, and which links a role's
 * preset makes worth showing. Nothing here grants access. Every route and
 * handler behind these links authorizes the request with an `OrgPermission`
 * (ADR 0062), so a member holding a grant still reaches a page by URL.
 */

/** A role string from storage or the wire, or null when it is not a role. */
export function parseOrgRole(value: unknown): OrgRole | null {
	return orgRoles.find((role) => role === value) ?? null
}

export function orgRoleLabel(role: OrgRole | null) {
	switch (role) {
		case 'owner':
			return 'Owner'
		case 'admin':
			return 'Admin'
		case 'member':
			return 'Member'
		case 'billing':
			return 'Billing'
		case null:
			return 'Collaborator'
		default: {
			const exhaustive: never = role
			return exhaustive
		}
	}
}

/** Roles whose preset includes `billing:write`. */
export function orgRoleManagesBilling(role: OrgRole | null) {
	return role === 'owner' || role === 'admin' || role === 'billing'
}

/** Roles whose preset includes `member:write` and `org:write`. */
export function orgRoleManagesMembers(role: OrgRole | null) {
	return role === 'owner' || role === 'admin'
}

/** Roles whose preset includes `team:read`; Billing has `member:read` only. */
export function orgRoleReadsTeams(role: OrgRole | null) {
	return role === 'owner' || role === 'admin' || role === 'member'
}

/** Roles that may hold `package:create`: every seat role, never Billing. */
export function orgRoleMayCreatePackages(role: OrgRole | null) {
	return role === 'owner' || role === 'admin' || role === 'member'
}

/** Owner or Admin: the preset already holds what a grant could give. */
export function orgRoleHasFullAccess(role: OrgRole | null) {
	return role === 'owner' || role === 'admin'
}

/** How an Owner's or Admin's role-held access reads; null for other roles. */
export function orgRoleAccessSummary(role: OrgRole | null) {
	if (role === 'owner') return 'Full access'
	if (role === 'admin') {
		return 'Full access except deleting the organization or changing Owners'
	}
	return null
}

/** What an access page says about a person, by role; null is a collaborator. */
export function orgRoleAccessDescription(
	role: OrgRole | null,
	orgSlug: string,
) {
	switch (role) {
		case 'owner':
			return `Owner of @${orgSlug}. Owners can use and manage everything in this organization, so there is nothing to grant.`
		case 'admin':
			return `Admin of @${orgSlug}. Admins can use and manage everything in this organization, so there is nothing to grant.`
		case 'member':
			return 'Member. Their role and organization settings can also let them create their own packages and credentials.'
		case 'billing':
			return 'Billing member. They only get what is granted here, plus billing.'
		default:
			return 'Outside collaborator. They are not a member, so only grants made here reach them.'
	}
}
