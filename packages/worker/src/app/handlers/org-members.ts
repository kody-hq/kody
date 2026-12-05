import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { proveMembershipEffects } from '#worker/orgs/access-delegation.ts'
import {
	hasMemberAccessReview,
	reviewMemberAccess,
	type MemberAccessReview,
} from '#worker/orgs/offboarding.ts'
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
	OrgMemberView,
	OrgMembersLoaderData,
} from '#universal/loader-data.ts'
import { orgRoleLabel } from '#universal/org-pages.ts'
import {
	inviteLinkUrl,
	readInviteLinkOptions,
} from '#app/invite-link-options.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import {
	inviteRoleDenial,
	isSeatRole,
	removalDenial,
	roleChangeDenial,
	roleLosesAccess,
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
	updateOrgMemberRole,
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
import { onMemberSoftRemoved } from '#worker/orgs/member-offboarding.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	countLiveOwners,
	countMemberCredentialsByPerson,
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

function toMemberView(member: ListedOrgMember): OrgMemberView {
	return {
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

function toInviteView(invite: ListedOrgInvite): OrgInviteView {
	return {
		id: invite.id,
		kind: invite.kind,
		role: invite.role,
		roleLabel: invite.role ? orgRoleLabel(invite.role) : null,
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
	return (await listPendingOrgInvites(db, orgId)).map(toInviteView)
}

export async function loadOrgMemberInviteLinks(db: D1Database, orgId: string) {
	const links = await listActiveOrgInviteLinks(db, orgId)
	const teams = await listTeams(db, orgId, [
		...new Set(links.flatMap((link) => link.teamIds)),
	])
	const teamNames = new Map(teams.map((team) => [team.id, team.name]))
	return links.flatMap((link) => toInviteLinkView(link, teamNames))
}

async function canAssignInviteTeam(
	input: { env: Env; user: Parameters<typeof orgHasPermission>[1] },
	teamId: string,
) {
	try {
		await proveMembershipEffects({
			actor: { env: input.env, request: input.user.request },
			teamIds: [teamId],
			operation: ['member:write'],
		})
		return true
	} catch (error) {
		if (error instanceof McpCallerError) return false
		throw error
	}
}

export async function loadAssignableInviteTeams(input: {
	env: Env
	user: Parameters<typeof orgHasPermission>[1]
	orgId: string
}) {
	const teams = await listTeams(input.env.APP_DB, input.orgId)
	const choices = await Promise.all(
		teams.map(async ({ id, slug, name }) =>
			(await canAssignInviteTeam(input, id)) ? { id, slug, name } : null,
		),
	)
	return choices.filter((team) => team !== null)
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
	const role = input.user.request.membership?.role
	const credentialCounts =
		role === 'owner' || role === 'admin'
			? await countMemberCredentialsByPerson(
					input.env.APP_DB,
					input.org.id,
					members.map(({ userId }) => userId),
				)
			: null
	const roles: ReadonlyArray<OrgRole> = ['owner', 'admin', 'member', 'billing']
	const optionsFor = (currentRole?: OrgRole) =>
		Promise.all(
			roles
				.filter((role) => role !== currentRole)
				.map(async (role) => {
					try {
						await proveMembershipEffects({
							actor: { env: input.env, request: input.user.request },
							role,
							currentRole,
							operation: ['member:write'],
						})
						return role
					} catch (error) {
						if (error instanceof McpCallerError) return null
						throw error
					}
				}),
		).then((options) =>
			options.filter((role): role is OrgRole => role !== null),
		)
	const [inviteRoles, roleOptions, inviteTeamIds] = canManage
		? await Promise.all([
				optionsFor(),
				Promise.all(
					[...new Set(members.map((member) => member.role))].map(
						async (role) => [role, await optionsFor(role)] as const,
					),
				).then(Object.fromEntries),
				Promise.all(
					teams.map(async (team) =>
						(await canAssignInviteTeam(input, team.id)) ? team.id : null,
					),
				).then((ids) => ids.filter((id) => id !== null)),
			])
		: ([[], {}, []] as const)
	return {
		ok: true,
		org: input.org,
		members: members.map((member) => ({
			...toMemberView(member),
			...(credentialCounts
				? { credentialCount: credentialCounts.get(member.userId) ?? 0 }
				: {}),
		})),
		invites: invites.map(toInviteView),
		inviteLinks: inviteLinks.flatMap((link) =>
			toInviteLinkView(link, teamNamesById),
		),
		teams: teams.map((team) => ({
			id: team.id,
			slug: team.slug,
			name: team.name,
		})),
		canManage,
		inviteRoles: [...inviteRoles],
		roleOptions,
		inviteTeamIds: [...inviteTeamIds],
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
	const demotingOwner = membership.role === 'owner' && role !== 'owner'
	const review = roleLosesAccess(membership.role, role)
		? await reviewMemberAccess(env.APP_DB, access.org.id, userId)
		: undefined
	const accessReview =
		review && hasMemberAccessReview(review) ? review : undefined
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
		if (role === 'owner' && membership.role !== 'owner') {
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
			expectedRole: membership.role,
			accessReview,
			...(await proveMembershipEffects({
				actor: { env, request: user.request },
				role,
				currentRole: membership.role,
				operation: ['member:write'],
			})),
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
	return operationResult({
		ok: true as const,
		...(accessReview ? { accessReview } : {}),
	})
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
	const removingOwner = membership.role === 'owner'
	if (removingOwner) {
		const owners = await countLiveOwners(env.APP_DB, access.org.id)
		if (owners <= 1) {
			return operationResult(
				{ ok: false, error: 'The last Owner cannot be removed.' },
				400,
			)
		}
	}
	let accessReview: MemberAccessReview | undefined
	try {
		accessReview = await onMemberSoftRemoved({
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
	return operationResult({
		ok: true as const,
		...(accessReview ? { accessReview } : {}),
	})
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
	role?: unknown
	teamIds?: ReadonlyArray<string>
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
	const token = generateInviteToken()
	const tokenHash = await sha256Hex(token)
	try {
		const created = await createInvite({
			db: env.APP_DB,
			orgId: access.org.id,
			kind: 'membership',
			role,
			teamIds: fields.teamIds,
			inviteeEmail,
			inviteeUsername,
			invitedByUserId: user.mcpUser.userId,
			tokenHash,
			effects: await proveMembershipEffects({
				actor: { env, request: user.request },
				role,
				teamIds: fields.teamIds,
				operation: ['member:write'],
			}),
			audit: orgAuditWriterFromRequest(env, user.request),
		})
		return operationResult({
			ok: true as const,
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
	} catch (error) {
		reportHandledError('create-organization-member-invite', error)
		return operationResult(
			{
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Unable to create that invite.',
			},
			403,
		)
	}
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
		if (fields.role === 'owner' || fields.role === 'admin') {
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
			actor: { env, request: user.request },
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
	if (
		invite.role &&
		inviteRoleDenial({
			actor: {
				isOwner: access.org.role === 'owner',
				isAdmin: access.org.role === 'admin',
			},
			role: invite.role,
		})
	) {
		return operationResult(
			{
				ok: false,
				error:
					invite.role === 'owner'
						? 'Only an Owner can revoke an Owner invite.'
						: 'Only an Owner or Admin can revoke an Admin invite.',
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
