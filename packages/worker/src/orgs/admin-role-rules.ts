/**
 * Who may hand out, change, or take away the Owner, Admin, and Billing roles.
 * Admin has Owner authority, but only an Owner may touch an Owner (change,
 * demote, remove, or promote to Owner). Billing carries `billing:read` and
 * `billing:write`, so only an Owner or Admin may assign or unassign it. A
 * Member who was granted `member:write` or `member:delete` cannot reach any of
 * these roles.
 */
import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'
import { hasOwnerAuthority } from '#worker/authorization/authorize.ts'

type RoleActor = { isOwner: boolean; isAdmin?: boolean }

type StoredRole = string | null | undefined

/**
 * Role facts about a membership row that is not the caller's: the member a
 * write targets, the person who sent an invite, the people a list is about.
 * The caller's own access is `authorize` with an `OrgPermission` (ADR 0062).
 */
export function isOwnerRole(role: StoredRole) {
	return role === 'owner'
}

/** A plain Member, the role workspace-wide member policies apply to. */
export function isMemberRole(role: StoredRole) {
	return role === 'member'
}

/** Owner or Admin: the role already holds everything a grant could give. */
export function roleHasFullAccess(role: StoredRole) {
	return role === 'owner' || role === 'admin'
}

/** The `actor` the denial rules below take, for a stored membership role. */
export function roleActor(role: StoredRole): Required<RoleActor> {
	return { isOwner: role === 'owner', isAdmin: role === 'admin' }
}

/** Moving a member off the Owner role. */
export function demotesOwner(currentRole: StoredRole, nextRole: StoredRole) {
	return currentRole === 'owner' && nextRole !== 'owner'
}

/** Moving a member onto the Owner role. */
export function promotesToOwner(currentRole: StoredRole, nextRole: StoredRole) {
	return nextRole === 'owner' && currentRole !== 'owner'
}

/**
 * A role stored when work was enqueued, narrowed to the live one; never raised
 * above enqueue time. Null when neither role covers the other.
 */
export function narrowStoredRole(
	storedRole: OrgRole,
	liveRole: OrgRole | null,
): OrgRole | null {
	if (!liveRole) return null
	if (storedRole === liveRole || liveRole === 'owner') return storedRole
	if (liveRole === 'admin' && storedRole !== 'owner') return storedRole
	if (storedRole === 'owner' || storedRole === 'admin') return liveRole
	// Member and Billing do not cover each other.
	return null
}

/** Roles that hold a paid seat. */
export function isSeatRole(role: string) {
	return role === 'owner' || role === 'admin' || role === 'member'
}

/** Why `actor` may not move a member from `currentRole` to `nextRole`, or null. */
export function roleChangeDenial(input: {
	actor: RoleActor
	currentRole: string
	nextRole: OrgRole
}): string | null {
	const { actor, currentRole, nextRole } = input
	if ((currentRole === 'owner' || nextRole === 'owner') && !actor.isOwner) {
		return 'Only an Owner can change the Owner role.'
	}
	if (
		(currentRole === 'admin' || nextRole === 'admin') &&
		!hasOwnerAuthority(actor)
	) {
		return 'Only an Owner or Admin can change the Admin role.'
	}
	if (
		(currentRole === 'billing' || nextRole === 'billing') &&
		!hasOwnerAuthority(actor)
	) {
		return 'Only an Owner or Admin can change the Billing role.'
	}
	return null
}

/** Why `actor` may not remove a member who has `targetRole`, or null. */
export function removalDenial(input: {
	actor: RoleActor
	targetRole: string
}): string | null {
	if (input.targetRole === 'owner' && !input.actor.isOwner) {
		return 'Only an Owner can remove an Owner.'
	}
	if (input.targetRole === 'admin' && !hasOwnerAuthority(input.actor)) {
		return 'Only an Owner or Admin can remove an Admin.'
	}
	return null
}

/**
 * Why `actor` may not invite (or revoke an invite or invite link) for `role`,
 * or null.
 */
export function inviteRoleDenial(input: {
	actor: RoleActor
	role: string
}): string | null {
	if (input.role === 'owner' && !input.actor.isOwner) {
		return 'Only an Owner can invite another Owner.'
	}
	if (input.role === 'admin' && !hasOwnerAuthority(input.actor)) {
		return 'Only an Owner or Admin can invite an Admin.'
	}
	if (input.role === 'billing' && !hasOwnerAuthority(input.actor)) {
		return 'Only an Owner or Admin can invite a Billing member.'
	}
	return null
}

/** Why `actor` may not revoke an invite for `role`, or null. */
export function inviteRevokeDenial(input: {
	actor: RoleActor
	role: string
}): string | null {
	if (!inviteRoleDenial(input)) return null
	if (input.role === 'owner') return 'Only an Owner can revoke an Owner invite.'
	if (input.role === 'admin') {
		return 'Only an Owner or Admin can revoke an Admin invite.'
	}
	return 'Only an Owner or Admin can revoke a Billing invite.'
}

/** Why `actor` may neither change nor remove a member with `targetRole`, or null. */
export function memberLockReason(input: {
	actor: RoleActor
	targetRole: string
}): string | null {
	if (input.targetRole === 'owner' && !input.actor.isOwner) {
		return 'Only an Owner can change or remove an Owner.'
	}
	if (input.targetRole === 'admin' && !hasOwnerAuthority(input.actor)) {
		return 'Only an Owner or Admin can change or remove an Admin.'
	}
	return null
}

/** Roles `actor` may not assign, invite, or move a member off. */
export function lockedRolesFor(actor: RoleActor): Array<OrgRole> {
	return orgRoles.filter(
		(role) =>
			roleChangeDenial({ actor, currentRole: role, nextRole: role }) !== null,
	)
}
