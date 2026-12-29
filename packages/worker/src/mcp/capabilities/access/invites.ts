import { fileStoreRpc } from '#worker/files/client.ts'
import {
	fileTreePermission,
	loadFileAncestors,
} from '#worker/files/tree-access.ts'
import {
	inviteRevokeDenial,
	inviteRoleDenial,
	isOwnerRole,
	isSeatRole,
	roleActor,
	roleHasFullAccess,
} from '#worker/orgs/admin-role-rules.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	type GrantPreset,
	resolveGrantPermissions,
} from '@kody-internal/shared/grant-presets.ts'
import type {
	OrgPermission,
	OrgResourceType,
} from '@kody-internal/shared/org-permissions.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { z } from 'zod'
import {
	compileAccessForActor,
	resourceGrantKey,
} from '#worker/authorization/access-compile.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { unmappableCredentialGrantWarnings } from '#mcp/capabilities/access/unmappable-credential-warnings.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { assertMemoryGrantsAllowedOnOrg } from '#mcp/memory/memory-owner.ts'
import { normalizeEmailAddress } from '#worker/email/address.ts'
import { normalizeUsername } from '#worker/identity/username.ts'
import {
	type GrantSubjectChoices,
	grantSubjectMatchSql,
} from '#worker/authorization/grant-subjects.ts'
import {
	authorize,
	computeEffectivePermissions,
	hasOwnerAuthority,
} from '#worker/authorization/authorize.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import {
	acceptMembershipInvite,
	createInvite,
	getInviteById,
	getInviteByTokenHash,
	markInviteAccepted,
	markInviteDeclined,
	markInviteExpired,
	markInviteRevoked,
	upsertGrant,
	type GrantResourceType,
	type StagedInviteGrant,
	type StoredInvite,
} from '#worker/orgs/access-writes.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import {
	credentialPermissionFamily,
	getOrgCredential,
} from '#worker/credentials/credential-ids.ts'
import {
	assertCanAcceptFreeOrgOwnership,
	assertCompedSeatAvailable,
} from '#worker/orgs/billing.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { sendOrgInviteEmail } from '#worker/orgs/invite-email.ts'
import { listTeams } from '#worker/orgs/org-teams-list.ts'
import { chatGrantTargets } from '#worker/orgs/chat-grant-targets.ts'
import { chatAudience } from '#worker/chat/feature.ts'
import { isChatPermission } from '#universal/chat-permissions.ts'
import { experimentOffMessage } from '#universal/feature-flags/experiments.ts'
import { isOrgActive } from '#worker/orgs/repo.ts'
import {
	orgAuditWriterFromRequest,
	recordOrgAuditEvent,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { syncSeatsAfterMembershipChange } from '#worker/orgs/seat-sync-after-membership.ts'
import {
	authorizeGrantRevoke,
	authorizeGrantTarget,
	generateInviteToken,
	grantPresetSchema,
	grantTargetTypeSchema,
	hashInviteToken,
	inviteAcceptPrompt,
	inviteAcceptUrl,
	inviteSchema,
	optionalInviteeEmail,
	optionalInviteeUsername,
	orgRoleSchema,
	readPermissionList,
	requireLiveOrg,
	canGrantOrgPermission,
	requireOrgPermission,
	requirePresetOrPermissions,
	resolveAuthorizedGrantPermissions,
	resolveGrantTarget,
	rethrowAccessError,
	manageAccessPermission,
} from './shared.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export function inviteMatchesUser(
	invite: StoredInvite,
	user: { email: string; username?: string },
) {
	if (!invite.inviteeEmail && !invite.inviteeUsername) return false
	if (invite.inviteeEmail) {
		const email = normalizeEmailAddress(user.email)
		if (!email || email !== invite.inviteeEmail) return false
	}
	if (invite.inviteeUsername) {
		const username = normalizeUsername(user.username ?? '')
		if (username !== invite.inviteeUsername) return false
	}
	return true
}

async function assertTeamsInOrg(
	db: D1Database,
	orgId: string,
	teamIds: ReadonlyArray<string>,
) {
	for (const teamId of teamIds) {
		const row = await db
			.prepare(
				`SELECT id FROM teams
				 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
			)
			.bind(teamId, orgId)
			.first<{ id: string }>()
		if (!row) {
			throw new McpCallerError(
				`Team ${teamId} was not found in this organization.`,
			)
		}
	}
}

function toInvitePayload(invite: StoredInvite, orgSlug: string) {
	return {
		id: invite.id,
		org_id: invite.orgId,
		org_slug: orgSlug,
		kind: invite.kind,
		role: invite.role,
		team_ids: invite.teamIds,
		resource_type: invite.resourceType,
		resource_id: invite.resourceId,
		preset: invite.preset,
		permissions: invite.permissions,
		invitee_email: invite.inviteeEmail,
		invitee_username: invite.inviteeUsername,
		status: invite.status,
		expires_at: invite.expiresAt,
	}
}

/**
 * An inviter who is no longer a member keeps grant invites valid only with a
 * direct grant here. Team seats and everyone-in-org grants both need a live
 * membership, and a live member already passed the check above.
 */
export const outsideInviterGrantSubjects = {
	user: 'include',
	team: {
		exclude:
			'Team seats need a live org membership (addTeamMember, offboarding tombstones them), and members pass before this check.',
	},
	org: {
		exclude:
			'An org subject grant only reaches live members, and members pass before this check.',
	},
	profile: {
		exclude:
			'Profile grants narrow a profile; they never grant the person behind it.',
	},
} as const satisfies GrantSubjectChoices

async function inviterAccess(
	db: D1Database,
	invite: StoredInvite,
	role: string | null,
	userId = invite.invitedByUserId,
) {
	return await compileAccessForActor({
		db,
		orgId: ownerIdFromStored(invite.orgId),
		userId,
		role: role as OrgRole | null,
	})
}

/** The permission that manages access to the resource a grant invite names. */
async function inviteManagePermission(
	db: D1Database,
	invite: StoredInvite,
): Promise<OrgPermission> {
	const resourceType = invite.resourceType
	if (!resourceType || resourceType === 'org') return 'member:write'
	if (resourceType === 'credential') {
		const credential = await getOrgCredential(
			db,
			ownerIdFromStored(invite.orgId),
			invite.resourceId ?? '',
		)
		if (!credential) return 'member:write'
		return manageAccessPermission(credentialPermissionFamily(credential.kind))
	}
	if (resourceType === 'machine_capability') {
		return manageAccessPermission('execution_context')
	}
	return manageAccessPermission(resourceType)
}

/** File access follows the folder tree, as it does when the invite is made. */
async function inviterManagesFile(
	env: Env,
	invite: StoredInvite,
	access: Awaited<ReturnType<typeof inviterAccess>>,
) {
	const orgId = ownerIdFromStored(invite.orgId)
	const fileId = invite.resourceId ?? ''
	const store = fileStoreRpc(env, orgId)
	const files = await loadFileAncestors(
		(id) =>
			withDeadline(
				{ label: 'store.metadata', timeoutMs: outboundTimeoutMs.durableObject },
				() => store.metadata(orgId, id),
			),
		fileId,
	)
	// A deleted file is reported by the target check that follows.
	if (!files.has(fileId)) return true
	return fileTreePermission(
		{
			orgId,
			permissions: access.orgPermissions,
			isOwner: access.isOwner,
			resourcePermissions: access.resourcePermissions,
			credentialScopes: null,
		},
		files,
		'file:manage_access',
		fileId,
	)
}

async function assertInviterStillValid(
	env: Env,
	db: D1Database,
	invite: StoredInvite,
) {
	const authorizer =
		invite.kind === 'membership'
			? (invite.roleAuthorizedByUserId ?? invite.invitedByUserId)
			: invite.invitedByUserId
	const requireOwner = invite.kind === 'membership' && isOwnerRole(invite.role)
	const requireOwnerAuthority =
		invite.kind === 'membership' &&
		invite.role !== null &&
		!requireOwner &&
		inviteRoleDenial({ actor: roleActor('member'), role: invite.role }) !== null
	const inviter = await db
		.prepare(
			`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(invite.orgId, authorizer)
		.first<{ role: string }>()
	if (requireOwner) {
		if (!isOwnerRole(inviter?.role)) {
			throw new McpCallerError(
				'This owner invite is no longer valid because the inviter is not an Owner.',
			)
		}
		return
	}
	if (requireOwnerAuthority) {
		if (!roleHasFullAccess(inviter?.role)) {
			throw new McpCallerError(
				`This ${invite.role} invite is no longer valid because the inviter is not an Owner or Admin.`,
			)
		}
		return
	}
	const noLongerAllowed = () =>
		new McpCallerError(
			'This invite is no longer valid because the inviter can no longer grant this access.',
		)
	if (invite.kind === 'membership') {
		if (!inviter) {
			throw new McpCallerError(
				'This invite is no longer valid because the inviter no longer has access.',
			)
		}
		const access = await inviterAccess(db, invite, inviter.role, authorizer)
		if (
			!hasOwnerAuthority(access) &&
			!access.orgPermissions.has('member:write')
		) {
			throw noLongerAllowed()
		}
		return access.validUntil
	}
	// A grant invite stays valid only while its inviter could still make it:
	// they hold the permission that manages access to that resource today.
	if (invite.resourceType && invite.resourceId) {
		const access = await inviterAccess(db, invite, inviter?.role ?? null)
		if (!hasOwnerAuthority(access)) {
			const permission = await inviteManagePermission(db, invite)
			const held =
				invite.resourceType === 'file'
					? await inviterManagesFile(env, invite, access)
					: access.orgPermissions.has(permission) ||
						(access.resourcePermissions
							.get(resourceGrantKey(invite.resourceType, invite.resourceId))
							?.has(permission) ??
							false)
			if (!held) throw noLongerAllowed()
		}
	}
	// Grant invites may come from outside collaborators who still hold a grant.
	if (inviter) return
	const subjectMatch = grantSubjectMatchSql({
		subjects: outsideInviterGrantSubjects,
		personId: invite.invitedByUserId,
	})
	const grant = await db
		.prepare(
			`SELECT g.id AS id FROM all_grants g
			 WHERE g.org_id = ?
			   AND ${subjectMatch.sql}
			   AND g.deleted_at IS NULL
			 LIMIT 1`,
		)
		.bind(invite.orgId, ...subjectMatch.binds)
		.first<{ id: string }>()
	if (!grant) {
		throw new McpCallerError(
			'This invite is no longer valid because the inviter no longer has access.',
		)
	}
}

async function assertStagedGrantAuthority(
	db: D1Database,
	invite: StoredInvite,
	target: GrantInviteTarget,
	userId: string,
	permissions: ReadonlyArray<OrgPermission>,
) {
	const membership = await db
		.prepare(
			`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(invite.orgId, userId)
		.first<{ role: OrgRole }>()
	const access = await inviterAccess(
		db,
		invite,
		membership?.role ?? null,
		userId,
	)
	const permission =
		target.family === 'org'
			? 'member:write'
			: manageAccessPermission(target.family)
	if (
		(target.family === 'org' &&
			permissions.some(
				(permission) => !canGrantOrgPermission(access, permission),
			)) ||
		(!hasOwnerAuthority(access) &&
			!access.orgPermissions.has(permission) &&
			!access.resourcePermissions
				.get(resourceGrantKey(target.resourceType, target.resourceId))
				?.has(permission))
	) {
		throw new McpCallerError(
			'This invite is no longer valid because a staged grant authorizer can no longer grant this access.',
		)
	}
	return access.validUntil
}

/**
 * The permission family a grant invite resolves against. A credential must
 * still exist and be live: an invite never creates a grant on a deleted id.
 */
async function grantInviteFamily(
	env: Env,
	db: D1Database,
	orgId: string,
	resourceType: GrantResourceType,
	resourceId: string,
): Promise<OrgResourceType | 'org'> {
	switch (resourceType) {
		case 'chat': {
			const rooms = await chatGrantTargets(db, orgId, [resourceId])
			if (!rooms.has(resourceId)) {
				throw new McpCallerError(
					'This invite is no longer valid because the chat room is unavailable.',
				)
			}
			return resourceType
		}
		case 'file': {
			const owner = ownerIdFromStored(orgId)
			const file = await withDeadline(
				{
					label: 'file_store.metadata',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => fileStoreRpc(env, owner).metadata(owner, resourceId),
			)
			if (!file?.revisionId)
				throw new McpCallerError(
					'This invite is no longer valid because its file was deleted.',
				)
			return 'file'
		}
		case 'credential': {
			const credential = await getOrgCredential(db, orgId, resourceId)
			if (!credential?.live) {
				throw new McpCallerError(
					'This invite is no longer valid because its credential was deleted.',
				)
			}
			return credentialPermissionFamily(credential.kind)
		}
		case 'org':
		case 'package':
		case 'app':
		case 'job':
		case 'memory':
		case 'email':
		case 'execution_context':
		case 'machine_capability':
			return resourceType
		default: {
			const exhaustive: never = resourceType
			throw new Error(`Unhandled grant resource type: ${String(exhaustive)}`)
		}
	}
}

type GrantInviteTarget = {
	resourceType: GrantResourceType
	resourceId: string
	family: OrgResourceType | 'org'
}

async function resolveStagedInviteTarget(
	db: D1Database,
	orgId: string,
	grant: StagedInviteGrant,
): Promise<GrantInviteTarget | null> {
	const { resourceType } = grant
	const resourceId = grant.resourceId ?? (resourceType === 'org' ? orgId : null)
	if (!resourceId) return null
	switch (resourceType) {
		case 'org':
			if (resourceId !== orgId) return null
			break
		case 'package':
		case 'app': {
			const row = await db
				.prepare(
					`SELECT id FROM saved_packages WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(resourceId, orgId)
				.first<{ id: string }>()
			if (!row) return null
			break
		}
		case 'credential': {
			const credential = await getOrgCredential(
				db,
				ownerIdFromStored(orgId),
				resourceId,
			)
			if (!credential?.live) return null
			return {
				resourceType,
				resourceId,
				family: credentialPermissionFamily(credential.kind),
			}
		}
		case 'chat':
			if (!(await chatGrantTargets(db, orgId, [resourceId])).has(resourceId))
				return null
			break
	}
	return { resourceType, resourceId, family: resourceType }
}

async function assertInviteTargetsStillValid(
	env: Env,
	db: D1Database,
	invite: StoredInvite,
): Promise<GrantInviteTarget | null> {
	const kind = invite.kind
	switch (kind) {
		case 'membership':
			await assertTeamsInOrg(db, invite.orgId, invite.teamIds)
			return null
		case 'grant': {
			const { resourceType, resourceId } = invite
			if (!resourceType || !resourceId) {
				throw new McpCallerError('This grant invite is missing a resource.')
			}
			const family = await grantInviteFamily(
				env,
				db,
				invite.orgId,
				resourceType,
				resourceId,
			)
			try {
				resolveGrantPermissions({
					family,
					preset: invite.preset,
					permissions: invite.permissions,
				})
			} catch (error) {
				throw new McpCallerError(
					error instanceof Error ? error.message : 'Invalid grant invite.',
				)
			}
			return { resourceType, resourceId, family }
		}
		default: {
			const exhaustive: never = kind
			throw new Error(`Unknown invite kind: ${String(exhaustive)}`)
		}
	}
}

async function acceptStoredInvite(input: {
	db: D1Database
	env: Env
	invite: StoredInvite
	acceptedByUserId: string
	audit: OrgAuditWriter
}) {
	const { invite } = input
	const org =
		invite.kind === 'membership'
			? await input.db
					.prepare(
						`SELECT o.access_epoch FROM orgs o WHERE o.id = ?${andActiveOrgSql('o')}`,
					)
					.bind(invite.orgId)
					.first<{ access_epoch: number }>()
			: null
	if (
		invite.kind === 'membership'
			? !org
			: !(await isOrgActive(input.db, invite.orgId))
	) {
		throw new McpCallerError(
			'This invite is no longer valid because the organization is not active.',
		)
	}
	let authorityExpiresAt =
		(await assertInviterStillValid(input.env, input.db, invite)) ?? null
	const checkStagedAuthority = async (
		target: GrantInviteTarget,
		authorizer: string,
		permissions: ReadonlyArray<OrgPermission>,
	) => {
		const expiry = await assertStagedGrantAuthority(
			input.db,
			invite,
			target,
			authorizer,
			permissions,
		)
		if (expiry && (!authorityExpiresAt || expiry < authorityExpiresAt))
			authorityExpiresAt = expiry
	}
	if (
		invite.resourceType === 'chat' ||
		invite.permissions?.some(isChatPermission)
	) {
		const enabled = await chatAudience(input.db, invite.orgId, [
			input.acceptedByUserId,
			invite.invitedByUserId,
		])
		if (!enabled.has(input.acceptedByUserId))
			throw new McpCallerError(experimentOffMessage('chat'))
		if (!enabled.has(invite.invitedByUserId))
			throw new McpCallerError(
				'This invite is no longer valid because the inviter can no longer grant this access.',
			)
	}
	const grantTarget = await assertInviteTargetsStillValid(
		input.env,
		input.db,
		invite,
	)
	const stagedGrants = []
	if (invite.kind === 'membership') {
		for (const grant of invite.stagedGrants) {
			const target = await resolveStagedInviteTarget(
				input.db,
				invite.orgId,
				grant,
			)
			if (!target) continue
			const authorizedByUserId =
				grant.authorizedByUserId ?? invite.invitedByUserId
			const permissions = resolveGrantPermissions({
				family: target.family,
				preset: grant.preset ?? null,
				permissions: grant.permissions ?? null,
			})
			if (permissions.some(isChatPermission)) {
				const enabled = await chatAudience(input.db, invite.orgId, [
					input.acceptedByUserId,
					authorizedByUserId,
				])
				if (
					!enabled.has(input.acceptedByUserId) ||
					!enabled.has(authorizedByUserId)
				) {
					const nonChatPermissions = permissions.filter(
						(permission) => !isChatPermission(permission),
					)
					if (nonChatPermissions.length === 0) continue
					await checkStagedAuthority(
						target,
						authorizedByUserId,
						nonChatPermissions,
					)
					stagedGrants.push({
						target,
						grant: { ...grant, preset: null, permissions: nonChatPermissions },
					})
					continue
				}
			}
			await checkStagedAuthority(target, authorizedByUserId, permissions)
			stagedGrants.push({ grant, target })
		}
	}
	if (invite.kind === 'membership' && isOwnerRole(invite.role)) {
		await assertCanAcceptFreeOrgOwnership({
			db: input.db,
			orgId: invite.orgId,
			userId: input.acceptedByUserId,
		})
	}
	if (invite.kind === 'membership' && isSeatRole(invite.role ?? 'member')) {
		await assertCompedSeatAvailable(
			input.db,
			invite.orgId,
			input.acceptedByUserId,
		)
	}
	if (invite.kind === 'membership') {
		if (!org) throw new Error('Missing active organization.')
		await acceptMembershipInvite({
			db: input.db,
			invite,
			userId: input.acceptedByUserId,
			accessEpoch: org.access_epoch,
			authorityExpiresAt,
			grants: stagedGrants.map(({ grant, target }) => ({
				...target,
				preset: grant.preset ?? null,
				permissions: grant.permissions ?? null,
				createdByUserId: grant.authorizedByUserId ?? invite.invitedByUserId,
			})),
			audit: input.audit,
		})
		if (isSeatRole(invite.role ?? 'member')) {
			await syncSeatsAfterMembershipChange({
				db: input.db,
				env: input.env,
				orgId: invite.orgId,
			})
		}
		return
	}
	// Block redeem of pending team-memory grants created before personal-only.
	if (invite.kind === 'grant' && grantTarget?.resourceType === 'memory') {
		await assertMemoryGrantsAllowedOnOrg(
			input.db,
			ownerIdFromStored(invite.orgId),
		)
	}
	// Claim the invite before side effects so a concurrent redeem loses the
	// pending→accepted compare-and-set instead of applying access twice.
	try {
		await markInviteAccepted({
			db: input.db,
			inviteId: invite.id,
			acceptedByUserId: input.acceptedByUserId,
		})
	} catch (error) {
		if (
			error instanceof Error &&
			error.message === 'Invite could not be accepted.'
		) {
			throw new McpCallerError('This invite was already accepted.')
		}
		throw error
	}
	if (!grantTarget) {
		throw new McpCallerError('This grant invite is missing a resource.')
	}
	await upsertGrant({
		db: input.db,
		orgId: invite.orgId,
		resourceType: grantTarget.resourceType,
		resourceId: grantTarget.resourceId,
		family: grantTarget.family,
		subject: { type: 'user', id: input.acceptedByUserId },
		preset: invite.preset,
		permissions: invite.permissions,
		createdByUserId: invite.invitedByUserId,
		audit: input.audit,
	})
	await recordOrgAuditEvent(input.audit, {
		orgId: invite.orgId,
		action: 'invite.accepted',
		resourceType: 'invite',
		resourceId: invite.id,
		targetUserId: input.acceptedByUserId,
		details: { kind: invite.kind },
	})
}

/**
 * Rejects a pending invite that can no longer be used, marking a lapsed one
 * expired. Shared by accept and decline.
 */
async function assertInvitePending(db: D1Database, invite: StoredInvite) {
	if (invite.status === 'revoked') {
		throw new McpCallerError('This invite was revoked.')
	}
	if (invite.status === 'accepted') {
		throw new McpCallerError('This invite was already accepted.')
	}
	const expiresAtMs = Date.parse(invite.expiresAt)
	if (Number.isNaN(expiresAtMs)) {
		throw new Error(`Invite ${invite.id} has expires_at ${invite.expiresAt}.`)
	}
	if (invite.status === 'expired' || expiresAtMs <= Date.now()) {
		if (invite.status === 'pending') {
			await markInviteExpired({ db, inviteId: invite.id })
		}
		throw new McpCallerError('This invite has expired.')
	}
}

type InviteRecipient = { userId: string; email: string; username?: string }

function assertInviteForRecipient(invite: StoredInvite, user: InviteRecipient) {
	if (!inviteMatchesUser(invite, user)) {
		throw new McpCallerError(
			'This invite is addressed to a different email or username.',
		)
	}
}

/**
 * Accept an invite already proven to be this person's (by its token, or by
 * the web session for an invite addressed to them). Returns the live org.
 */
export async function acceptAddressedInvite(input: {
	db: D1Database
	env: Env
	invite: StoredInvite
	user: InviteRecipient
	audit: OrgAuditWriter
}) {
	await assertInvitePending(input.db, input.invite)
	assertInviteForRecipient(input.invite, input.user)
	const org = await requireLiveOrg(input.db, input.invite.orgId)
	await acceptStoredInvite({
		db: input.db,
		env: input.env,
		invite: input.invite,
		acceptedByUserId: input.user.userId,
		audit: input.audit,
	})
	return org
}

/** The recipient turns down a pending invite addressed to them. */
export async function declineAddressedInvite(input: {
	db: D1Database
	invite: StoredInvite
	user: InviteRecipient
	audit: OrgAuditWriter
}) {
	await assertInvitePending(input.db, input.invite)
	assertInviteForRecipient(input.invite, input.user)
	await markInviteDeclined({
		db: input.db,
		orgId: input.invite.orgId,
		inviteId: input.invite.id,
		declinedByUserId: input.user.userId,
		audit: input.audit,
	})
}

export const inviteCreateCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'inviteCreate',
		contextRuns: 'deny',
		orgPermission: 'none',
		requiresLivePerson: true,
		description:
			'Invite someone to the organization this request is bound to, by email or username. kind membership needs member:write and adds them with a role (and optional teams). kind grant needs manage access on the resource and gives them a preset or permission list. The invitee accepts or declines in the browser at accept_url while signed in as the invited account (the invite also waits on their Waiting page), or an agent calls inviteAccept with the token. The token is returned once. Invites expire in 7 days.',
		keywords: ['invite', 'member', 'grant', 'email', 'username'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			kind: z.enum(['membership', 'grant']),
			email: z.string().min(1).optional(),
			username: z.string().min(1).optional(),
			role: orgRoleSchema.optional(),
			team_ids: z.array(z.string().min(1)).optional(),
			resource_type: grantTargetTypeSchema.optional(),
			resource_id: z.string().min(1).optional(),
			preset: grantPresetSchema.optional(),
			permissions: z.array(z.string().min(1)).optional(),
		}),
		outputSchema: z.object({
			invite: inviteSchema,
			token: z.string(),
			accept_url: z
				.string()
				.optional()
				.describe(
					'Browser page for this invite. Send it only to the invitee: it shows who the invite is for, and accepting needs the invited email or username.',
				),
			prompt: z.string(),
			warnings: z
				.array(z.string())
				.describe(
					'Share-time warnings, e.g. the package has unmappable credentials this invitee could make its code use once they accept. The invite was still created.',
				),
		}),
		async handler(args, ctx) {
			try {
				const user = requireMcpUser(ctx.callerContext)
				const request = requireMcpRequest(ctx.callerContext)
				const db = ctx.env.APP_DB
				const email = optionalInviteeEmail(args.email)
				const username = optionalInviteeUsername(args.username)
				const org = await requireLiveOrg(db, request.org.id)
				const kind = args.kind
				let role: OrgRole | null = null
				let teamIds: Array<string> | null = null
				let teamNames: Array<string> = []
				let resourceType: GrantResourceType | null = null
				let resourceId: string | null = null
				let preset: GrantPreset | null = null
				let permissions: Array<OrgPermission> | null = null
				switch (kind) {
					case 'membership': {
						await authorize({ env: ctx.env, request }, 'member:write')
						if (await isPersonalOrg(db, request.org.id)) {
							throw new McpCallerError(
								'Membership for your personal organization is managed with your account. Create a team organization to invite people.',
							)
						}
						if (args.resource_type || args.resource_id || args.preset) {
							throw new McpCallerError(
								'Membership invites do not take a resource or preset. Use kind grant for that.',
							)
						}
						if (args.permissions && args.permissions.length > 0) {
							throw new McpCallerError(
								'Membership invites do not take a permission list.',
							)
						}
						role = args.role ?? 'member'
						const inviteDenial = inviteRoleDenial({
							actor: await computeEffectivePermissions({
								env: ctx.env,
								request,
							}),
							role,
						})
						if (inviteDenial) throw new McpCallerError(inviteDenial)
						const ids = args.team_ids ?? []
						await assertTeamsInOrg(db, request.org.id, ids)
						teamIds = ids.length > 0 ? ids : null
						teamNames = (await listTeams(db, request.org.id, ids)).map(
							(team) => team.name,
						)
						break
					}
					case 'grant': {
						if (args.role || (args.team_ids && args.team_ids.length > 0)) {
							throw new McpCallerError(
								'Grant invites do not take a role or teams. Use kind membership for that.',
							)
						}
						if (!args.resource_type || !args.resource_id) {
							throw new McpCallerError(
								'Grant invites need resource_type and resource_id.',
							)
						}
						permissions = readPermissionList(args.permissions)
						requirePresetOrPermissions({
							preset: args.preset,
							permissions,
						})
						const target = await resolveGrantTarget(ctx, {
							type: args.resource_type,
							id: args.resource_id,
						})
						const scoped = await authorizeGrantTarget(
							ctx,
							target.resourceType,
							target.resourceId,
						)
						const resolved = await resolveAuthorizedGrantPermissions(ctx, {
							family: scoped.family,
							preset: args.preset,
							permissions,
						})
						resourceType = target.resourceType
						resourceId = target.resourceId
						preset = args.preset ?? null
						if (preset) {
							permissions = null
						} else {
							permissions = [...resolved]
						}
						break
					}
					default: {
						const exhaustive: never = kind
						throw new Error(`Unknown invite kind: ${String(exhaustive)}`)
					}
				}
				const token = generateInviteToken()
				const tokenHash = await hashInviteToken(token)
				const created = await createInvite({
					db,
					orgId: request.org.id,
					kind,
					role,
					teamIds,
					resourceType,
					resourceId,
					preset,
					permissions,
					inviteeEmail: email,
					inviteeUsername: username,
					invitedByUserId: user.userId,
					tokenHash,
					audit: orgAuditWriterFromRequest(ctx.env, request),
				})
				const invite = await getInviteById({
					db,
					orgId: request.org.id,
					inviteId: created.id,
				})
				if (!invite) throw new Error('Invite was not saved.')
				if (kind === 'membership' && role) {
					await sendOrgInviteEmail({
						env: ctx.env,
						token,
						inviteeEmail: email ?? null,
						inviteeUsername: username ?? null,
						orgName: org.display_name || org.slug,
						role,
						teamNames,
						expiresAt: invite.expiresAt,
					})
				}
				const warnings =
					invite.kind === 'grant' &&
					invite.resourceType === 'package' &&
					invite.resourceId
						? await unmappableCredentialGrantWarnings({
								env: ctx.env,
								orgId: request.org.id,
								resourceType: invite.resourceType,
								resourceId: invite.resourceId,
								permissions: resolveGrantPermissions({
									family: 'package',
									preset: invite.preset,
									permissions: invite.permissions,
								}),
								changesAllowed: false,
								request,
							})
						: []
				const acceptUrl = inviteAcceptUrl(ctx.callerContext.baseUrl, token)
				return {
					invite: toInvitePayload(invite, org.slug),
					token,
					...(acceptUrl ? { accept_url: acceptUrl } : {}),
					prompt: inviteAcceptPrompt({
						orgSlug: org.slug,
						token,
						url: acceptUrl,
					}),
					warnings,
				}
			} catch (error) {
				rethrowAccessError(error)
			}
		},
	},
)

export const inviteAcceptCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'inviteAccept',
		contextRuns: 'deny',
		orgPermission: 'org:read',
		requiresLivePerson: true,
		description:
			'Accept an invitation addressed to your account email or username. Pass the token from inviteCreate. Membership invites add you to that organization. Grant invites write the grant. The prompt from inviteCreate includes the organization slug and this call.',
		keywords: ['invite', 'accept', 'join', 'token'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			token: z.string().min(1),
		}),
		outputSchema: z.object({
			invite_id: z.string(),
			org_id: z.string(),
			org_slug: z.string(),
			kind: z.enum(['membership', 'grant']),
			status: z.literal('accepted'),
		}),
		async handler(args, ctx) {
			try {
				const { user, request, db } = await requireOrgPermission(
					ctx,
					'org:read',
				)
				const tokenHash = await hashInviteToken(args.token)
				const invite = await getInviteByTokenHash(db, tokenHash)
				if (
					!invite ||
					!(await timingSafeEqualString(invite.tokenHash, tokenHash))
				) {
					throw new McpCallerError('Invite token is not valid.')
				}
				const org = await acceptAddressedInvite({
					db,
					env: ctx.env,
					invite,
					user,
					audit: orgAuditWriterFromRequest(ctx.env, request),
				})
				return {
					invite_id: invite.id,
					org_id: invite.orgId,
					org_slug: org.slug,
					kind: invite.kind,
					status: 'accepted' as const,
				}
			} catch (error) {
				rethrowAccessError(error)
			}
		},
	},
)

export const inviteRevokeCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'inviteRevoke',
		contextRuns: 'deny',
		orgPermission: 'none',
		requiresLivePerson: true,
		description:
			'Revoke a pending invite in the organization this request is bound to. Membership invites need member:write. Grant invites need manage access on that resource (or member:write for an org grant). Accepted invites stay in place; remove the member or grant separately.',
		keywords: ['invite', 'revoke', 'cancel'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			invite_id: z.string().min(1),
		}),
		outputSchema: z.object({
			invite_id: z.string(),
			status: z.literal('revoked'),
		}),
		async handler(args, ctx) {
			try {
				const request = requireMcpRequest(ctx.callerContext)
				const db = ctx.env.APP_DB
				const invite = await getInviteById({
					db,
					orgId: request.org.id,
					inviteId: args.invite_id,
				})
				if (!invite) {
					throw new McpCallerError('Invite was not found in this organization.')
				}
				const kind = invite.kind
				switch (kind) {
					case 'membership': {
						await authorize({ env: ctx.env, request }, 'member:write')
						const revokeDenial = invite.role
							? inviteRevokeDenial({
									actor: await computeEffectivePermissions({
										env: ctx.env,
										request,
									}),
									role: invite.role,
								})
							: null
						if (revokeDenial) throw new McpCallerError(revokeDenial)
						break
					}
					case 'grant': {
						if (!invite.resourceType || !invite.resourceId) {
							throw new McpCallerError(
								'This grant invite is missing a resource.',
							)
						}
						await authorizeGrantRevoke(
							ctx,
							invite.resourceType,
							invite.resourceId,
						)
						break
					}
					default: {
						const exhaustive: never = kind
						throw new Error(`Unknown invite kind: ${String(exhaustive)}`)
					}
				}
				await markInviteRevoked({
					db,
					orgId: request.org.id,
					inviteId: invite.id,
					audit: orgAuditWriterFromRequest(ctx.env, request),
				})
				return { invite_id: invite.id, status: 'revoked' as const }
			} catch (error) {
				rethrowAccessError(error)
			}
		},
	},
)
