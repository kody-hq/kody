import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
	getLiveOrgMembership,
	listOrgMembers,
	listPendingOrgInvites,
	type ListedOrgInvite,
	type ListedOrgMember,
} from '#worker/orgs/org-members-list.ts'
import { syncSeatsAfterMembershipChange } from '#worker/orgs/seat-sync-after-membership.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'

const orgRoleValues = ['owner', 'admin', 'member', 'billing'] as const

function isOrgRole(value: unknown): value is OrgRole {
	return (
		typeof value === 'string' &&
		(orgRoleValues as ReadonlyArray<string>).includes(value)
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

export const loadOrgMembersData = Effect.fn('org-members.loadOrgMembersData')(
	function* (input: {
		env: Env
		user: Parameters<typeof orgHasPermission>[1]
		org: ManagedOrg
	}): Effect.fn.Return<OrgMembersLoaderData, unknown> {
		// Signup orgs keep membership management off the web — invite flows there
		// would let a second owner treat the account org like a team org.
		const canManage =
			!input.org.personal &&
			(yield* legacy('org-members.loadOrgMembersData.orgHasPermission', () =>
				orgHasPermission(input.env, input.user, 'member:write'),
			))
		const [members, invites, inviteLinks, teams] = yield* Effect.all(
			[
				legacy('org-members.loadOrgMembersData.listOrgMembers', () =>
					listOrgMembers(input.env.APP_DB, input.org.id),
				),
				canManage
					? legacy('org-members.loadOrgMembersData.listPendingOrgInvites', () =>
							listPendingOrgInvites(input.env.APP_DB, input.org.id),
						)
					: Effect.succeed([]),
				canManage
					? legacy(
							'org-members.loadOrgMembersData.listActiveOrgInviteLinks',
							() => listActiveOrgInviteLinks(input.env.APP_DB, input.org.id),
						)
					: Effect.succeed([]),
				canManage
					? legacy('org-members.loadOrgMembersData.listTeams', () =>
							listTeams(input.env.APP_DB, input.org.id),
						)
					: Effect.succeed([]),
			],
			{ concurrency: 'unbounded' },
		)
		const teamNamesById = new Map(teams.map((team) => [team.id, team.name]))
		return {
			ok: true as const,
			org: input.org,
			members: members.map(toMemberView),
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
		}
	},
)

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

export const setOrganizationMemberRole = Effect.fn(
	'org-members.setOrganizationMemberRole',
)(function* ({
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
	const access = yield* legacy(
		'org-members.setOrganizationMemberRole.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	const role = fields.role
	if (!userId || !isOrgRole(role)) {
		return operationResult(
			{ ok: false as const, error: 'A member and role are required.' as const },
			400,
		)
	}
	const membership = yield* legacy(
		'org-members.setOrganizationMemberRole.getLiveOrgMembership',
		() => getLiveOrgMembership(env.APP_DB, access.org.id, userId),
	)
	if (!membership) {
		return operationResult(
			{
				ok: false as const,
				error: 'That person is not a member of this organization.' as const,
			},
			404,
		)
	}
	const roleDenial = roleChangeDenial({
		actor: yield* legacy(
			'org-members.setOrganizationMemberRole.computeEffectivePermissions',
			() => computeEffectivePermissions({ env, request: user.request }),
		),
		currentRole: membership.role,
		nextRole: role,
	})
	if (roleDenial) {
		return operationResult({ ok: false as const, error: roleDenial }, 403)
	}
	const demotingOwner = membership.role === 'owner' && role !== 'owner'
	if (demotingOwner) {
		const owners = yield* legacy(
			'org-members.setOrganizationMemberRole.countLiveOwners',
			() => countLiveOwners(env.APP_DB, access.org.id),
		)
		if (owners <= 1) {
			return operationResult(
				{
					ok: false as const,
					error: 'The last Owner cannot be demoted.' as const,
				},
				400,
			)
		}
	}
	const outcome1 = yield* Effect.gen(function* () {
		if (role === 'owner' && membership.role !== 'owner') {
			yield* legacy(
				'org-members.setOrganizationMemberRole.assertCanAcceptFreeOrgOwnership',
				() =>
					assertCanAcceptFreeOrgOwnership({
						db: env.APP_DB,
						orgId: access.org.id,
						userId,
					}),
			)
		}
		yield* legacy(
			'org-members.setOrganizationMemberRole.updateOrgMemberRole',
			() =>
				updateOrgMemberRole({
					db: env.APP_DB,
					orgId: access.org.id,
					userId,
					audit: orgAuditWriterFromRequest(env, user.request),
					role,
					protectLastOwner: demotingOwner,
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error
						? error.message
						: 'Unable to update that member.'
				return {
					value: operationResult({ ok: false as const, error: message }, 400),
				}
			}),
		),
	)
	if (outcome1) return outcome1.value
	if (seatRole(membership.role) !== seatRole(role)) {
		yield* legacy(
			'org-members.setOrganizationMemberRole.syncSeatsAfterMembershipChange',
			() =>
				syncSeatsAfterMembershipChange({
					db: env.APP_DB,
					env,
					orgId: access.org.id,
				}),
		)
	}
	return operationResult({ ok: true as const })
})
export const removeOrganizationMember = Effect.fn(
	'org-members.removeOrganizationMember',
)(function* ({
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
	const access = yield* legacy(
		'org-members.removeOrganizationMember.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:delete',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	if (!userId) {
		return operationResult(
			{ ok: false as const, error: 'A member is required.' as const },
			400,
		)
	}
	const membership = yield* legacy(
		'org-members.removeOrganizationMember.getLiveOrgMembership',
		() => getLiveOrgMembership(env.APP_DB, access.org.id, userId),
	)
	if (!membership) {
		return operationResult(
			{
				ok: false as const,
				error: 'That person is not a member of this organization.' as const,
			},
			404,
		)
	}
	const removeDenial = removalDenial({
		actor: yield* legacy(
			'org-members.removeOrganizationMember.computeEffectivePermissions',
			() => computeEffectivePermissions({ env, request: user.request }),
		),
		targetRole: membership.role,
	})
	if (removeDenial) {
		return operationResult({ ok: false as const, error: removeDenial }, 403)
	}
	const removingOwner = membership.role === 'owner'
	if (removingOwner) {
		const owners = yield* legacy(
			'org-members.removeOrganizationMember.countLiveOwners',
			() => countLiveOwners(env.APP_DB, access.org.id),
		)
		if (owners <= 1) {
			return operationResult(
				{
					ok: false as const,
					error: 'The last Owner cannot be removed.' as const,
				},
				400,
			)
		}
	}
	const outcome2 = yield* Effect.gen(function* () {
		yield* Effect.gen(function* () {
			const argument1 = new Date(yield* Clock.currentTimeMillis)
			return yield* legacy(
				'org-members.removeOrganizationMember.onMemberSoftRemoved',
				() =>
					onMemberSoftRemoved({
						env,
						orgId: access.org.id,
						userId,
						deletedAt: argument1.toISOString(),
						audit: orgAuditWriterFromRequest(env, user.request),
					}),
			)
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error
						? error.message
						: 'Unable to remove that member.'
				return {
					value: operationResult({ ok: false as const, error: message }, 400),
				}
			}),
		),
	)
	if (outcome2) return outcome2.value
	if (seatRole(membership.role)) {
		yield* legacy(
			'org-members.removeOrganizationMember.syncSeatsAfterMembershipChange',
			() =>
				syncSeatsAfterMembershipChange({
					db: env.APP_DB,
					env,
					orgId: access.org.id,
				}),
		)
	}
	return operationResult({ ok: true as const })
})
export const inviteOrganizationMember = Effect.fn(
	'org-members.inviteOrganizationMember',
)(function* ({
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
	orgSlug?: string
}) {
	const access = yield* legacy(
		'org-members.inviteOrganizationMember.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	const invitee =
		typeof fields.invitee === 'string' ? fields.invitee.trim() : ''
	const emailInput = typeof fields.email === 'string' ? fields.email.trim() : ''
	const usernameInput =
		typeof fields.username === 'string' ? fields.username.trim() : ''
	if (fields.role !== undefined && !isOrgRole(fields.role)) {
		return operationResult(
			{ ok: false as const, error: 'Choose a valid role.' as const },
			400,
		)
	}
	const role = isOrgRole(fields.role) ? fields.role : 'member'
	let inviteeEmail: string | null = null
	let inviteeUsername: string | null = null
	if (emailInput || (invitee.includes('@') && !usernameInput)) {
		const email = normalizeEmailAddress(emailInput || invitee)
		if (!email) {
			return operationResult(
				{ ok: false as const, error: 'Enter a valid email address.' as const },
				400,
			)
		}
		inviteeEmail = email
	} else {
		const username = normalizeUsername(usernameInput || invitee)
		const formatError = getUsernameFormatValidationError(username)
		if (formatError) {
			return operationResult(
				{
					ok: false as const,
					error: 'Enter an email or a valid username.' as const,
				},
				400,
			)
		}
		inviteeUsername = username
	}
	const inviteDenial = inviteRoleDenial({
		actor: yield* legacy(
			'org-members.inviteOrganizationMember.computeEffectivePermissions',
			() => computeEffectivePermissions({ env, request: user.request }),
		),
		role,
	})
	if (inviteDenial) {
		return operationResult({ ok: false as const, error: inviteDenial }, 403)
	}
	const token = generateInviteToken()
	const tokenHash = yield* legacy(
		'org-members.inviteOrganizationMember.sha256Hex',
		() => sha256Hex(token),
	)
	const created = yield* legacy(
		'org-members.inviteOrganizationMember.createInvite',
		() =>
			createInvite({
				db: env.APP_DB,
				orgId: access.org.id,
				kind: 'membership',
				role,
				inviteeEmail,
				inviteeUsername,
				invitedByUserId: user.mcpUser.userId,
				tokenHash,
				audit: orgAuditWriterFromRequest(env, user.request),
			}),
	)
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
})
export const createOrganizationInviteLink = Effect.fn(
	'org-members.createOrganizationInviteLink',
)(function* ({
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
	const access = yield* legacy(
		'org-members.createOrganizationInviteLink.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()

	if (fields.role !== undefined && !isInviteLinkRole(fields.role)) {
		if (fields.role === 'owner' || fields.role === 'admin') {
			return operationResult(
				{
					ok: false as const,
					error: 'Invite links cannot grant the Owner or Admin role.' as const,
				},
				400,
			)
		}
		return operationResult(
			{ ok: false as const, error: 'Choose a valid role.' as const },
			400,
		)
	}
	const role = isInviteLinkRole(fields.role) ? fields.role : 'member'
	const label =
		typeof fields.label === 'string'
			? fields.label
			: fields.label == null
				? null
				: undefined
	if (label === undefined) {
		return operationResult(
			{ ok: false as const, error: 'Label must be text.' as const },
			400,
		)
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
			{
				ok: false as const,
				error: 'Default teams must be a list of team ids.' as const,
			},
			400,
		)
	}
	const parsedOptions = readInviteLinkOptions(fields)
	if (!parsedOptions.ok)
		return operationResult(
			{ ok: false as const, error: parsedOptions.error },
			400,
		)
	const { allowedEmailDomains, maxUses, expiresAt } = parsedOptions.options
	const token = generateInviteLinkToken()
	const tokenHash = yield* legacy(
		'org-members.createOrganizationInviteLink.hashInviteLinkToken',
		() => hashInviteLinkToken(token),
	)
	return yield* Effect.gen(function* () {
		const created = yield* legacy(
			'org-members.createOrganizationInviteLink.createOrgInviteLink',
			() =>
				createOrgInviteLink({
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
				}),
		)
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
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error
						? error.message
						: 'Unable to create that invite link.'
				return operationResult({ ok: false as const, error: message }, 400)
			}),
		),
	)
})
export const revokeOrganizationInviteLink = Effect.fn(
	'org-members.revokeOrganizationInviteLink',
)(function* ({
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
	const access = yield* legacy(
		'org-members.revokeOrganizationInviteLink.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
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
			{ ok: false as const, error: 'An invite link is required.' as const },
			400,
		)
	}
	const outcome4 = yield* Effect.gen(function* () {
		yield* legacy(
			'org-members.revokeOrganizationInviteLink.revokeOrgInviteLink',
			() =>
				revokeOrgInviteLink({
					db: env.APP_DB,
					orgId: access.org.id,
					linkId,
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error
						? error.message
						: 'Unable to revoke that invite link.'
				return {
					value: operationResult({ ok: false as const, error: message }, 400),
				}
			}),
		),
	)
	if (outcome4) return outcome4.value
	return operationResult({ ok: true as const })
})

export const revokeOrganizationMemberInvite = Effect.fn(
	'org-members.revokeOrganizationMemberInvite',
)(function* ({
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
	const access = yield* legacy(
		'org-members.revokeOrganizationMemberInvite.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgMembershipWriteResponse()
	const inviteId = typeof inviteIdInput === 'string' ? inviteIdInput.trim() : ''
	const invite = inviteId
		? yield* legacy(
				'org-members.revokeOrganizationMemberInvite.getInviteById',
				() =>
					getInviteById({
						db: env.APP_DB,
						orgId: access.org.id,
						inviteId,
					}),
			)
		: null
	if (!invite || invite.kind !== 'membership') {
		return operationResult(
			{ ok: false as const, error: 'That invite was not found.' as const },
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
				ok: false as const,
				error:
					invite.role === 'owner'
						? 'Only an Owner can revoke an Owner invite.'
						: 'Only an Owner or Admin can revoke an Admin invite.',
			},
			403,
		)
	}
	const outcome5 = yield* Effect.gen(function* () {
		yield* legacy(
			'org-members.revokeOrganizationMemberInvite.markInviteRevoked',
			() =>
				markInviteRevoked({
					db: env.APP_DB,
					orgId: access.org.id,
					inviteId: invite.id,
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error
						? error.message
						: 'Unable to revoke that invite.'
				return {
					value: operationResult({ ok: false as const, error: message }, 400),
				}
			}),
		),
	)
	if (outcome5) return outcome5.value
	return operationResult({ ok: true as const })
})
