import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	orgHasPermission,
	resolveOrgManagementAccess,
	type ManagedOrg,
} from '#app/org-management-access.ts'
import type {
	OrgInviteLinkView,
	OrgInviteView,
	OrgMembersPageMember,
	OrgMembersLoaderData,
} from '#universal/loader-data.ts'
import { orgRoleLabel } from '#universal/org-pages.ts'
import {
	inviteLinkUrl,
	readInviteLinkOptions,
} from '#worker/orgs/invite-link-options.ts'
import {
	AuthorizationError,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	authorizeGrantTarget,
	requirePresetOrPermissions,
	resolveAuthorizedGrantPermissions,
} from '#mcp/capabilities/access/shared.ts'
import { pendingInviteAccessSchema } from '#universal/org-people-mutations.ts'
import {
	demotesOwner,
	inviteRevokeDenial,
	inviteRoleDenial,
	isOwnerRole,
	isSeatRole,
	lockedRolesFor,
	memberLockReason,
	promotesToOwner,
	roleHasFullAccess,
	removalDenial,
	roleChangeDenial,
} from '#worker/orgs/admin-role-rules.ts'
import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import { normalizeEmailAddress } from '#worker/email/address.ts'
import {
	getUsernameFormatValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import {
	getInviteById,
	createInvite,
	markInviteRevoked,
	updatePendingInvite,
	updateOrgMemberRole,
	type StoredStagedInviteGrant,
} from '#worker/orgs/access-writes.ts'
import { assertCanAcceptFreeOrgOwnership } from '#worker/orgs/billing.ts'
import {
	createOrgInviteLink,
	generateInviteLinkToken,
	hashInviteLinkToken,
	isInviteLinkRole,
	listActiveOrgInviteLinks,
	revokeOrgInviteLink,
	type ListedInviteLink,
} from '#worker/orgs/invite-links.ts'
import { listTeams } from '#worker/orgs/org-teams-list.ts'
import { sendOrgInviteEmail } from '#worker/orgs/invite-email.ts'
import { onMemberSoftRemoved } from '#worker/orgs/member-offboarding.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	countLiveOwners,
	getLiveOrgMembership,
	listOrgMembers,
	listPendingOrgInvites,
	type ListedOrgInvite,
	type ListedOrgMember,
} from '#worker/orgs/org-members-list.ts'
import { syncSeatsAfterMembershipChange } from '#worker/orgs/seat-sync-after-membership.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'

function isOrgRole(value: unknown): value is OrgRole {
	return (
		typeof value === 'string' &&
		(orgRoles as ReadonlyArray<string>).includes(value)
	)
}

function seatRole(role: string) {
	return isSeatRole(role)
}

function generateInviteToken() {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	return toHex(bytes)
}

function inviteAcceptPrompt(input: { orgSlug: string; token: string }) {
	return `You are invited to the ${input.orgSlug} organization. Call inviteAccept with this token: ${input.token}. The token is shown once and cannot be looked up later.`
}

function toMemberView(
	member: ListedOrgMember,
	viewer: {
		actor: { isOwner: boolean; isAdmin?: boolean }
		ownerCount: number
	},
): OrgMembersPageMember {
	return {
		lastOwner: isOwnerRole(member.role) && viewer.ownerCount <= 1,
		lockedReason: memberLockReason({
			actor: viewer.actor,
			targetRole: member.role,
		}),
		hasFullAccess: roleHasFullAccess(member.role),
		userId: member.userId,
		username: member.username,
		displayName: member.displayName,
		avatarUrl: member.username
			? buildUserAvatarUrl({
					username: member.username,
					avatarKey: member.avatarKey,
				})
			: null,
		role: member.role,
		roleLabel: orgRoleLabel(member.role),
	}
}

function toInviteView(
	invite: ListedOrgInvite,
	teamNames: Map<string, string>,
): OrgInviteView {
	return {
		id: invite.id,
		kind: invite.kind,
		role: invite.role,
		roleLabel: invite.role ? orgRoleLabel(invite.role) : null,
		teamIds: invite.teamIds,
		teamNames: invite.teamIds.flatMap((id) => teamNames.get(id) ?? []),
		stagedGrants: invite.stagedGrants,
		inviteeEmail: invite.inviteeEmail,
		inviteeUsername: invite.inviteeUsername,
		expiresAt: invite.expiresAt,
	}
}

function toInviteLinkView(
	link: ListedInviteLink,
	teamNamesById: Map<string, string>,
): Array<OrgInviteLinkView> {
	if (link.target.kind !== 'membership') return []
	return [
		{
			id: link.id,
			role: link.target.role,
			roleLabel: orgRoleLabel(link.target.role),
			label: link.label,
			teamIds: link.teamIds,
			teamNames: link.teamIds.flatMap((teamId) => {
				const name = teamNamesById.get(teamId)
				return name ? [name] : []
			}),
			allowedEmailDomains: link.allowedEmailDomains,
			maxUses: link.maxUses,
			useCount: link.useCount,
			lastUsedAt: link.lastUsedAt,
			expiresAt: link.expiresAt,
			createdAt: link.createdAt,
			createdByUsername: link.createdByUsername,
			createdByDisplayName: link.createdByDisplayName,
		},
	]
}

export async function loadOrgPendingMemberInvites(
	db: D1Database,
	orgId: string,
) {
	const invites = await listPendingOrgInvites(db, orgId)
	const teams = await listTeams(db, orgId, [
		...new Set(invites.flatMap((invite) => invite.teamIds)),
	])
	const teamNames = new Map(teams.map((team) => [team.id, team.name]))
	return invites.map((invite) => toInviteView(invite, teamNames))
}

export async function loadOrgMemberInviteLinks(db: D1Database, orgId: string) {
	const links = await listActiveOrgInviteLinks(db, orgId)
	const teams = await listTeams(db, orgId, [
		...new Set(links.flatMap((link) => link.teamIds)),
	])
	const teamNames = new Map(teams.map((team) => [team.id, team.name]))
	return links.flatMap((link) => toInviteLinkView(link, teamNames))
}

export async function loadAssignableInviteTeams(input: {
	env: Env
	user: Parameters<typeof orgHasPermission>[1]
	orgId: string
}) {
	const teams = await listTeams(input.env.APP_DB, input.orgId)
	return teams.map(({ id, slug, name }) => ({ id, slug, name }))
}

export async function loadOrgMembersData(input: {
	env: Env
	user: Parameters<typeof orgHasPermission>[1]
	org: ManagedOrg
	includeInvites?: boolean
}): Promise<OrgMembersLoaderData> {
	// Signup orgs keep membership management off the web — invite flows there
	// would let a second owner treat the account org like a team org.
	const canManage =
		!input.org.personal &&
		(await orgHasPermission(input.env, input.user, 'member:write'))
	const includeInvites = canManage && input.includeInvites !== false
	const [members, invites, inviteLinks, teams] = await Promise.all([
		listOrgMembers(input.env.APP_DB, input.org.id),
		includeInvites
			? listPendingOrgInvites(input.env.APP_DB, input.org.id)
			: Promise.resolve([]),
		includeInvites
			? listActiveOrgInviteLinks(input.env.APP_DB, input.org.id)
			: Promise.resolve([]),
		includeInvites ? listTeams(input.env.APP_DB, input.org.id) : [],
	])
	const teamNamesById = new Map(teams.map((team) => [team.id, team.name]))
	const actor = await computeEffectivePermissions({
		env: input.env,
		request: input.user.request,
	})
	const ownerCount = members.filter((member) => isOwnerRole(member.role)).length
	return {
		ok: true,
		org: input.org,
		lockedRoles: lockedRolesFor(actor),
		members: members.map((member) =>
			toMemberView(member, { actor, ownerCount }),
		),
		invites: invites.map((invite) => toInviteView(invite, teamNamesById)),
		inviteLinks: inviteLinks.flatMap((link) =>
			toInviteLinkView(link, teamNamesById),
		),
		teams: teams.map((team) => ({
			id: team.id,
			slug: team.slug,
			name: team.name,
		})),
		canManage,
	}
}

function personalOrgMembershipWriteResponse() {
	return operationResult(
		{
			ok: false,
			error:
				'Membership for your personal organization is managed with your account. Create a team organization to invite people.',
		},
		400,
	)
}

export async function setOrganizationMemberRole({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	userId?: unknown
	role?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	const role = fields.role
	if (!userId || !isOrgRole(role)) {
		return operationResult(
			{ ok: false, error: 'A member and role are required.' },
			400,
		)
	}
	const membership = await getLiveOrgMembership(
		env.APP_DB,
		access.org.id,
		userId,
	)
	if (!membership) {
		return operationResult(
			{
				ok: false,
				error: 'That person is not a member of this organization.',
			},
			404,
		)
	}
	const roleDenial = roleChangeDenial({
		actor: await computeEffectivePermissions({ env, request: user.request }),
		currentRole: membership.role,
		nextRole: role,
	})
	if (roleDenial) {
		return operationResult({ ok: false, error: roleDenial }, 403)
	}
	const demotingOwner = demotesOwner(membership.role, role)
	if (demotingOwner) {
		const owners = await countLiveOwners(env.APP_DB, access.org.id)
		if (owners <= 1) {
			return operationResult(
				{ ok: false, error: 'The last Owner cannot be demoted.' },
				400,
			)
		}
	}
	try {
		if (promotesToOwner(membership.role, role)) {
			await assertCanAcceptFreeOrgOwnership({
				db: env.APP_DB,
				orgId: access.org.id,
				userId,
			})
		}
		await updateOrgMemberRole({
			db: env.APP_DB,
			orgId: access.org.id,
			userId,
			audit: orgAuditWriterFromRequest(env, user.request),
			role,
			protectLastOwner: demotingOwner,
		})
	} catch (error) {
		reportHandledError('set-organization-member-role-update', error)
		const message =
			error instanceof Error ? error.message : 'Unable to update that member.'
		return operationResult({ ok: false, error: message }, 400)
	}
	if (seatRole(membership.role) !== seatRole(role)) {
		await syncSeatsAfterMembershipChange({
			db: env.APP_DB,
			env,
			orgId: access.org.id,
		})
	}
	return operationResult({ ok: true as const })
}
export async function removeOrganizationMember({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	userId?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:delete',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	if (!userId) {
		return operationResult({ ok: false, error: 'A member is required.' }, 400)
	}
	const membership = await getLiveOrgMembership(
		env.APP_DB,
		access.org.id,
		userId,
	)
	if (!membership) {
		return operationResult(
			{
				ok: false,
				error: 'That person is not a member of this organization.',
			},
			404,
		)
	}
	const removeDenial = removalDenial({
		actor: await computeEffectivePermissions({ env, request: user.request }),
		targetRole: membership.role,
	})
	if (removeDenial) {
		return operationResult({ ok: false, error: removeDenial }, 403)
	}
	if (isOwnerRole(membership.role)) {
		const owners = await countLiveOwners(env.APP_DB, access.org.id)
		if (owners <= 1) {
			return operationResult(
				{ ok: false, error: 'The last Owner cannot be removed.' },
				400,
			)
		}
	}
	try {
		await onMemberSoftRemoved({
			env,
			orgId: access.org.id,
			userId,
			deletedAt: new Date().toISOString(),
			audit: orgAuditWriterFromRequest(env, user.request),
		})
	} catch (error) {
		reportHandledError('remove-organization-member-soft-remove', error)
		const message =
			error instanceof Error ? error.message : 'Unable to remove that member.'
		return operationResult({ ok: false, error: message }, 400)
	}
	if (seatRole(membership.role)) {
		await syncSeatsAfterMembershipChange({
			db: env.APP_DB,
			env,
			orgId: access.org.id,
		})
	}
	return operationResult({ ok: true as const })
}
type InviteMemberAccess = {
	role?: unknown
	teamIds?: unknown
	stagedGrants?: unknown
}

async function validateInviteMemberAccess(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	orgId: string
	fields: InviteMemberAccess
	existingGrants?: ReadonlyArray<StoredStagedInviteGrant>
}) {
	const parsed = pendingInviteAccessSchema.safeParse(input.fields)
	if (!parsed.success)
		throw new McpCallerError('Choose valid invite access settings.')
	const { role, teamIds, stagedGrants } = parsed.data
	const ids = teamIds === undefined ? undefined : [...new Set(teamIds)]
	const teams = await listTeams(input.env.APP_DB, input.orgId, ids ?? [])
	if (ids && teams.length !== ids.length)
		throw new McpCallerError(
			'An assigned team was not found in this organization.',
		)
	const ctx = {
		env: input.env,
		callerContext: { request: input.user.request, user: input.user.mcpUser },
	}
	const targets = new Set<string>()
	const grantIds = new Set<string>()
	const unchanged = new Map<string, StoredStagedInviteGrant>()
	for (const grant of stagedGrants ?? []) {
		if (grantIds.has(grant.id))
			throw new McpCallerError('Choose a unique ID for each staged grant.')
		grantIds.add(grant.id)
		const resourceId =
			grant.resourceId ?? (grant.resourceType === 'org' ? input.orgId : null)
		if (!resourceId)
			throw new McpCallerError('Choose a resource for each staged grant.')
		const target = `${grant.resourceType}:${resourceId}`
		if (targets.has(target))
			throw new McpCallerError('Choose only one staged grant per resource.')
		targets.add(target)
		const existing = input.existingGrants?.find(
			(entry) => entry.id === grant.id,
		)
		if (
			existing &&
			existing.resourceType === grant.resourceType &&
			existing.resourceId === grant.resourceId &&
			(existing.preset ?? null) === (grant.preset ?? null) &&
			JSON.stringify(existing.permissions?.toSorted() ?? []) ===
				JSON.stringify(grant.permissions?.toSorted() ?? [])
		) {
			unchanged.set(grant.id, existing)
			continue
		}
		requirePresetOrPermissions({
			preset: grant.preset ?? undefined,
			permissions: grant.permissions ?? null,
		})
		const { family } = await authorizeGrantTarget(
			ctx,
			grant.resourceType,
			resourceId,
		)
		await resolveAuthorizedGrantPermissions(ctx, {
			family,
			preset: grant.preset,
			permissions: grant.permissions ?? null,
		})
	}
	return {
		role,
		teamIds: ids,
		teamNames: teams.map((team) => team.name),
		stagedGrants: stagedGrants?.map(
			(grant) =>
				unchanged.get(grant.id) ?? {
					...grant,
					authorizedByUserId: input.user.mcpUser.userId,
				},
		),
	}
}

function inviteMemberAccessErrorResponse(error: unknown) {
	if (!(error instanceof McpCallerError)) throw error
	return operationResult(
		{ ok: false as const, error: error.message },
		error instanceof AuthorizationError ? 403 : 400,
	)
}

export async function inviteOrganizationMember({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	invitee?: unknown
	email?: unknown
	username?: unknown
	orgSlug?: string
} & InviteMemberAccess) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	const invitee =
		typeof fields.invitee === 'string' ? fields.invitee.trim() : ''
	const emailInput = typeof fields.email === 'string' ? fields.email.trim() : ''
	const usernameInput =
		typeof fields.username === 'string' ? fields.username.trim() : ''
	if (fields.role !== undefined && !isOrgRole(fields.role)) {
		return operationResult({ ok: false, error: 'Choose a valid role.' }, 400)
	}
	const role = isOrgRole(fields.role) ? fields.role : 'member'
	let inviteeEmail: string | null = null
	let inviteeUsername: string | null = null
	if (emailInput || (invitee.includes('@') && !usernameInput)) {
		const email = normalizeEmailAddress(emailInput || invitee)
		if (!email) {
			return operationResult(
				{ ok: false, error: 'Enter a valid email address.' },
				400,
			)
		}
		inviteeEmail = email
	} else {
		const username = normalizeUsername(usernameInput || invitee)
		const formatError = getUsernameFormatValidationError(username)
		if (formatError) {
			return operationResult(
				{ ok: false, error: 'Enter an email or a valid username.' },
				400,
			)
		}
		inviteeUsername = username
	}
	const inviteDenial = inviteRoleDenial({
		actor: await computeEffectivePermissions({ env, request: user.request }),
		role,
	})
	if (inviteDenial) {
		return operationResult({ ok: false, error: inviteDenial }, 403)
	}
	let settings
	try {
		settings = await validateInviteMemberAccess({
			env,
			user,
			orgId: access.org.id,
			fields,
		})
	} catch (error) {
		return inviteMemberAccessErrorResponse(error)
	}
	const token = generateInviteToken()
	const tokenHash = await sha256Hex(token)
	const created = await createInvite({
		db: env.APP_DB,
		orgId: access.org.id,
		kind: 'membership',
		role,
		teamIds: settings.teamIds,
		stagedGrants: settings.stagedGrants,
		inviteeEmail,
		inviteeUsername,
		invitedByUserId: user.mcpUser.userId,
		tokenHash,
		audit: orgAuditWriterFromRequest(env, user.request),
	})
	const { sent: emailSent } = await sendOrgInviteEmail({
		env,
		requestUrl: request.url,
		inviteeEmail,
		inviteeUsername,
		orgName: access.org.displayName || access.org.slug,
		role,
		teamNames: settings.teamNames,
		expiresAt: created.expiresAt,
	})
	return operationResult({
		ok: true as const,
		emailSent,
		invite: {
			id: created.id,
			expiresAt: created.expiresAt,
			token,
			prompt: inviteAcceptPrompt({
				orgSlug: access.org.slug,
				token,
			}),
		},
	})
}
export async function updateOrganizationMemberInvite({
	request,
	env,
	user,
	orgSlug,
	inviteId,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	orgSlug: string
	inviteId: string
} & InviteMemberAccess) {
	const access = await resolveOrgManagementAccess({
		request,
		env,
		user,
		orgSlug,
		permission: 'member:write',
	})
	if (!access.ok)
		return operationResult({ ok: false, error: access.error }, access.status)
	if (access.org.personal) return personalOrgMembershipWriteResponse()
	const invite = await getInviteById({
		db: env.APP_DB,
		orgId: access.org.id,
		inviteId,
	})
	if (
		invite?.kind !== 'membership' ||
		invite.status !== 'pending' ||
		invite.expiresAt <= new Date().toISOString()
	)
		return operationResult(
			{ ok: false, error: 'That pending invite was not found.' },
			404,
		)
	const actor = await computeEffectivePermissions({
		env,
		request: user.request,
	})
	const existingDenial = inviteRoleDenial({
		actor,
		role: invite.role ?? 'member',
	})
	if (existingDenial)
		return operationResult({ ok: false, error: existingDenial }, 403)
	let settings
	try {
		settings = await validateInviteMemberAccess({
			env,
			user,
			orgId: access.org.id,
			fields,
			existingGrants: invite.stagedGrants,
		})
	} catch (error) {
		return inviteMemberAccessErrorResponse(error)
	}
	const { role, teamIds, stagedGrants } = settings
	const changedRole = role === invite.role ? undefined : role
	if (changedRole) {
		const denial = inviteRoleDenial({ actor, role: changedRole })
		if (denial) return operationResult({ ok: false, error: denial }, 403)
	}
	if (
		changedRole === undefined &&
		teamIds === undefined &&
		stagedGrants === undefined
	)
		return operationResult({ ok: true as const })
	const changed = await updatePendingInvite({
		db: env.APP_DB,
		orgId: access.org.id,
		inviteId,
		expectedRole: invite.role,
		expectedStagedGrants:
			stagedGrants === undefined ? undefined : invite.stagedGrants,
		role: changedRole,
		roleAuthorizedByUserId: changedRole ? user.mcpUser.userId : undefined,
		teamIds,
		stagedGrants,
		audit: orgAuditWriterFromRequest(env, user.request),
	})
	if (!changed)
		return operationResult(
			{ ok: false, error: 'That invite changed. Reload it and try again.' },
			409,
		)
	return operationResult({ ok: true as const })
}

export async function createOrganizationInviteLink({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	role?: unknown
	label?: unknown
	teamIds?: unknown
	allowedEmailDomains?: unknown
	domains?: unknown
	allowedDomains?: unknown
	maxUses?: unknown
	expiresAt?: unknown
	expiresInDays?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	if (fields.role !== undefined && !isInviteLinkRole(fields.role)) {
		if (
			roleHasFullAccess(typeof fields.role === 'string' ? fields.role : null)
		) {
			return operationResult(
				{
					ok: false,
					error: 'Invite links cannot grant the Owner or Admin role.',
				},
				400,
			)
		}
		return operationResult({ ok: false, error: 'Choose a valid role.' }, 400)
	}
	const role = isInviteLinkRole(fields.role) ? fields.role : 'member'
	const linkDenial = inviteRoleDenial({
		actor: await computeEffectivePermissions({ env, request: user.request }),
		role,
	})
	if (linkDenial) {
		return operationResult({ ok: false, error: linkDenial }, 403)
	}
	const label =
		typeof fields.label === 'string'
			? fields.label
			: fields.label == null
				? null
				: undefined
	if (label === undefined) {
		return operationResult({ ok: false, error: 'Label must be text.' }, 400)
	}
	const teamIds = Array.isArray(fields.teamIds)
		? fields.teamIds.filter(
				(entry): entry is string => typeof entry === 'string',
			)
		: fields.teamIds == null
			? []
			: null
	if (teamIds == null) {
		return operationResult(
			{ ok: false, error: 'Default teams must be a list of team ids.' },
			400,
		)
	}
	const parsedOptions = readInviteLinkOptions(fields)
	if (!parsedOptions.ok)
		return operationResult({ ok: false, error: parsedOptions.error }, 400)
	const { allowedEmailDomains, maxUses, expiresAt } = parsedOptions.options
	const token = generateInviteLinkToken()
	const tokenHash = await hashInviteLinkToken(token)
	try {
		const created = await createOrgInviteLink({
			db: env.APP_DB,
			orgId: access.org.id,
			target: { kind: 'membership', role },
			createdByUserId: user.mcpUser.userId,
			tokenHash,
			allowedEmailDomains,
			teamIds,
			label,
			maxUses,
			expiresAt,
			audit: orgAuditWriterFromRequest(env, user.request),
		})
		return operationResult({
			ok: true as const,
			inviteLink: {
				id: created.id,
				expiresAt: created.expiresAt,
				maxUses: created.maxUses,
				allowedEmailDomains: created.allowedEmailDomains,
				label: created.label,
				teamIds: created.teamIds,
				role,
				url: inviteLinkUrl(request, token),
				token,
			},
		})
	} catch (error) {
		reportHandledError('create-organization-invite-link', error)
		const message =
			error instanceof Error
				? error.message
				: 'Unable to create that invite link.'
		return operationResult({ ok: false, error: message }, 400)
	}
}
export async function revokeOrganizationInviteLink({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	linkId?: unknown
	id?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	const linkId =
		typeof fields.linkId === 'string'
			? fields.linkId.trim()
			: typeof fields.id === 'string'
				? fields.id.trim()
				: ''
	if (!linkId) {
		return operationResult(
			{ ok: false, error: 'An invite link is required.' },
			400,
		)
	}
	try {
		await revokeOrgInviteLink({
			db: env.APP_DB,
			orgId: access.org.id,
			linkId,
			audit: orgAuditWriterFromRequest(env, user.request),
		})
	} catch (error) {
		reportHandledError('revoke-organization-invite-link', error)
		const message =
			error instanceof Error
				? error.message
				: 'Unable to revoke that invite link.'
		return operationResult({ ok: false, error: message }, 400)
	}
	return operationResult({ ok: true as const })
}

export async function revokeOrganizationMemberInvite({
	request,
	env,
	user,
	orgSlug,
	inviteId: inviteIdInput,
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	orgSlug: string
	inviteId: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()
	const inviteId = typeof inviteIdInput === 'string' ? inviteIdInput.trim() : ''
	const invite = inviteId
		? await getInviteById({
				db: env.APP_DB,
				orgId: access.org.id,
				inviteId,
			})
		: null
	if (!invite || invite.kind !== 'membership') {
		return operationResult(
			{ ok: false, error: 'That invite was not found.' },
			404,
		)
	}
	const revokeDenial = invite.role
		? inviteRevokeDenial({
				actor: await computeEffectivePermissions({
					env,
					request: user.request,
				}),
				role: invite.role,
			})
		: null
	if (revokeDenial) {
		return operationResult(
			{
				ok: false,
				error: revokeDenial,
			},
			403,
		)
	}
	try {
		await markInviteRevoked({
			db: env.APP_DB,
			orgId: access.org.id,
			inviteId: invite.id,
			audit: orgAuditWriterFromRequest(env, user.request),
		})
	} catch (error) {
		reportHandledError('revoke-organization-member-invite', error)
		const message =
			error instanceof Error ? error.message : 'Unable to revoke that invite.'
		return operationResult({ ok: false, error: message }, 400)
	}
	return operationResult({ ok: true as const })
}
