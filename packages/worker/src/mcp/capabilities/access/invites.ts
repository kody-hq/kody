import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { fileStoreRpc } from '#worker/files/client.ts'
import {
	fileTreePermission,
	loadFileAncestors,
} from '#worker/files/tree-access.ts'
import { inviteRoleDenial, isSeatRole } from '#worker/orgs/admin-role-rules.ts'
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
import { McpCallerError } from '#mcp/caller-error.ts'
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
	addOrgMember,
	addTeamMember,
	createInvite,
	getInviteById,
	getInviteByTokenHash,
	markInviteAccepted,
	markInviteDeclined,
	markInviteExpired,
	markInviteRevoked,
	upsertGrant,
	type GrantResourceType,
	type StoredInvite,
} from '#worker/orgs/access-writes.ts'
import {
	credentialPermissionFamily,
	getOrgCredential,
} from '#worker/credentials/credential-ids.ts'
import {
	assertCanAcceptFreeOrgOwnership,
	assertCompedSeatAvailable,
} from '#worker/orgs/billing.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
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
	inviteSchema,
	optionalInviteeEmail,
	optionalInviteeUsername,
	orgRoleSchema,
	readPermissionList,
	requireLiveOrg,
	requireOrgPermission,
	requirePresetOrPermissions,
	resolveAuthorizedGrantPermissions,
	resolveGrantTarget,
	rethrowAccessError,
	manageAccessPermission,
} from './shared.ts'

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

const assertTeamsInOrg = Effect.fn('access.invites.assertTeamsInOrg')(
	function* (db: D1Database, orgId: string, teamIds: ReadonlyArray<string>) {
		for (const teamId of teamIds) {
			const row = yield* outbound(
				'access.invites.first',
				() =>
					db
						.prepare(
							`SELECT id FROM teams
				 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
						)
						.bind(teamId, orgId)
						.first<{ id: string }>(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
			if (!row) {
				return yield* Effect.fail(
					new McpCallerError(
						`Team ${teamId} was not found in this organization.`,
					),
				)
			}
		}
	},
)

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

const inviterAccess = Effect.fn('access.invites.inviterAccess')(function* (
	db: D1Database,
	invite: StoredInvite,
	role: string | null,
) {
	return yield* legacy('compileAccessForActor', () =>
		compileAccessForActor({
			db,
			orgId: ownerIdFromStored(invite.orgId),
			userId: invite.invitedByUserId,
			role: role as OrgRole | null,
		}),
	)
})

/** The permission that manages access to the resource a grant invite names. */
const inviteManagePermission: (
	db: D1Database,
	invite: StoredInvite,
) => Effect.Effect<OrgPermission, unknown> = Effect.fn(
	'access.invites.inviteManagePermission',
)(function* (db: D1Database, invite: StoredInvite) {
	const resourceType = invite.resourceType
	if (!resourceType || resourceType === 'org') return 'member:write'
	if (resourceType === 'credential') {
		const credential = yield* legacy('getOrgCredential', () =>
			getOrgCredential(
				db,
				ownerIdFromStored(invite.orgId),
				invite.resourceId ?? '',
			),
		)
		if (!credential) return 'member:write'
		return manageAccessPermission(credentialPermissionFamily(credential.kind))
	}
	if (resourceType === 'machine_capability') {
		return manageAccessPermission('execution_context')
	}
	return manageAccessPermission(resourceType)
})

/** File access follows the folder tree, as it does when the invite is made. */
const inviterManagesFile = Effect.fn('access.invites.inviterManagesFile')(
	function* (
		env: Env,
		invite: StoredInvite,
		access: Effect.Success<ReturnType<typeof inviterAccess>>,
	) {
		const orgId = ownerIdFromStored(invite.orgId)
		const fileId = invite.resourceId ?? ''
		const store = fileStoreRpc(env, orgId)
		const files = yield* legacy('loadFileAncestors', () =>
			loadFileAncestors((id) => store.metadata(orgId, id), fileId),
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
	},
)

const assertInviterStillValid = Effect.fn(
	'access.invites.assertInviterStillValid',
)(function* (env: Env, db: D1Database, invite: StoredInvite) {
	const requireOwner = invite.kind === 'membership' && invite.role === 'owner'
	const inviter = yield* outbound(
		'access.invites.first',
		() =>
			db
				.prepare(
					`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(invite.orgId, invite.invitedByUserId)
				.first<{ role: string }>(),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	if (requireOwner) {
		if (!inviter || inviter.role !== 'owner') {
			return yield* Effect.fail(
				new McpCallerError(
					'This owner invite is no longer valid because the inviter is not an Owner.',
				),
			)
		}
		return undefined
	}
	if (invite.kind === 'membership' && invite.role === 'admin') {
		if (!inviter || (inviter.role !== 'owner' && inviter.role !== 'admin')) {
			return yield* Effect.fail(
				new McpCallerError(
					'This admin invite is no longer valid because the inviter is not an Owner or Admin.',
				),
			)
		}
		return undefined
	}
	const noLongerAllowed = () =>
		new McpCallerError(
			'This invite is no longer valid because the inviter can no longer grant this access.',
		)
	if (invite.kind === 'membership') {
		if (!inviter) {
			return yield* Effect.fail(
				new McpCallerError(
					'This invite is no longer valid because the inviter no longer has access.',
				),
			)
		}
		const access = yield* inviterAccess(db, invite, inviter.role)
		if (
			!hasOwnerAuthority(access) &&
			!access.orgPermissions.has('member:write')
		) {
			return yield* Effect.fail(noLongerAllowed())
		}
		return undefined
	}
	// A grant invite stays valid only while its inviter could still make it:
	// they hold the permission that manages access to that resource today.
	if (invite.resourceType && invite.resourceId) {
		const access = yield* inviterAccess(db, invite, inviter?.role ?? null)
		if (!hasOwnerAuthority(access)) {
			const permission = yield* inviteManagePermission(db, invite)
			const held =
				invite.resourceType === 'file'
					? yield* inviterManagesFile(env, invite, access)
					: access.orgPermissions.has(permission) ||
						(access.resourcePermissions
							.get(resourceGrantKey(invite.resourceType, invite.resourceId))
							?.has(permission) ??
							false)
			if (!held) return yield* Effect.fail(noLongerAllowed())
		}
	}
	// Grant invites may come from outside collaborators who still hold a grant.
	if (inviter) return undefined
	const subjectMatch = grantSubjectMatchSql({
		subjects: outsideInviterGrantSubjects,
		personId: invite.invitedByUserId,
	})
	const grant = yield* outbound(
		'access.invites.first',
		() =>
			db
				.prepare(
					`SELECT g.id AS id FROM grants g
			 WHERE g.org_id = ?
			   AND ${subjectMatch.sql}
			   AND g.deleted_at IS NULL
			 LIMIT 1`,
				)
				.bind(invite.orgId, ...subjectMatch.binds)
				.first<{ id: string }>(),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	if (!grant) {
		return yield* Effect.fail(
			new McpCallerError(
				'This invite is no longer valid because the inviter no longer has access.',
			),
		)
	}
})

/**
 * The permission family a grant invite resolves against. A credential must
 * still exist and be live: an invite never creates a grant on a deleted id.
 */
const grantInviteFamily: (
	env: Env,
	db: D1Database,
	orgId: string,
	resourceType: GrantResourceType,
	resourceId: string,
) => Effect.Effect<OrgResourceType | 'org', unknown> = Effect.fn(
	'access.invites.grantInviteFamily',
)(function* (
	env: Env,
	db: D1Database,
	orgId: string,
	resourceType: GrantResourceType,
	resourceId: string,
) {
	switch (resourceType) {
		case 'file': {
			const owner = ownerIdFromStored(orgId)
			const file = yield* legacy('metadata', () =>
				fileStoreRpc(env, owner).metadata(owner, resourceId),
			)
			if (!file?.revisionId)
				return yield* Effect.fail(
					new McpCallerError(
						'This invite is no longer valid because its file was deleted.',
					),
				)
			return 'file'
		}
		case 'credential': {
			const credential = yield* legacy('getOrgCredential', () =>
				getOrgCredential(db, orgId, resourceId),
			)
			if (!credential?.live) {
				return yield* Effect.fail(
					new McpCallerError(
						'This invite is no longer valid because its credential was deleted.',
					),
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
			return yield* Effect.fail(
				new Error(`Unhandled grant resource type: ${String(exhaustive)}`),
			)
		}
	}
})

type GrantInviteTarget = {
	resourceType: GrantResourceType
	resourceId: string
	family: OrgResourceType | 'org'
}

const assertInviteTargetsStillValid: (
	env: Env,
	db: D1Database,
	invite: StoredInvite,
) => Effect.Effect<GrantInviteTarget | null, unknown> = Effect.fn(
	'access.invites.assertInviteTargetsStillValid',
)(function* (env: Env, db: D1Database, invite: StoredInvite) {
	const kind = invite.kind
	switch (kind) {
		case 'membership':
			yield* assertTeamsInOrg(db, invite.orgId, invite.teamIds)
			return null
		case 'grant': {
			const { resourceType, resourceId } = invite
			if (!resourceType || !resourceId) {
				return yield* Effect.fail(
					new McpCallerError('This grant invite is missing a resource.'),
				)
			}
			const family = yield* grantInviteFamily(
				env,
				db,
				invite.orgId,
				resourceType,
				resourceId,
			)
			{
				const tryExit = yield* Effect.exit(
					Effect.gen(function* () {
						resolveGrantPermissions({
							family,
							preset: invite.preset,
							permissions: invite.permissions,
						})
					}),
				)
				if (Exit.isFailure(tryExit)) {
					if (Cause.hasInterrupts(tryExit.cause))
						return yield* Effect.failCause(tryExit.cause)
					const error = Cause.squash(tryExit.cause)

					return yield* Effect.fail(
						new McpCallerError(
							error instanceof Error ? error.message : 'Invalid grant invite.',
						),
					)
				}
			}
			return { resourceType, resourceId, family }
		}
		default: {
			const exhaustive: never = kind
			return yield* Effect.fail(
				new Error(`Unknown invite kind: ${String(exhaustive)}`),
			)
		}
	}
})

const acceptStoredInvite = Effect.fn('access.invites.acceptStoredInvite')(
	function* (input: {
		db: D1Database
		env: Env
		invite: StoredInvite
		acceptedByUserId: string
		audit: OrgAuditWriter
	}) {
		const { invite } = input
		if (
			!(yield* legacy('isOrgActive', () => isOrgActive(input.db, invite.orgId)))
		) {
			return yield* Effect.fail(
				new McpCallerError(
					'This invite is no longer valid because the organization is not active.',
				),
			)
		}
		yield* assertInviterStillValid(input.env, input.db, invite)
		const grantTarget = yield* assertInviteTargetsStillValid(
			input.env,
			input.db,
			invite,
		)
		if (invite.kind === 'membership' && (invite.role ?? 'member') === 'owner') {
			yield* legacy('assertCanAcceptFreeOrgOwnership', () =>
				assertCanAcceptFreeOrgOwnership({
					db: input.db,
					orgId: invite.orgId,
					userId: input.acceptedByUserId,
				}),
			)
		}
		if (invite.kind === 'membership' && isSeatRole(invite.role ?? 'member')) {
			yield* legacy('assertCompedSeatAvailable', () =>
				assertCompedSeatAvailable(
					input.db,
					invite.orgId,
					input.acceptedByUserId,
				),
			)
		}
		// Block redeem of pending team-memory grants created before personal-only.
		if (invite.kind === 'grant' && grantTarget?.resourceType === 'memory') {
			yield* legacy('assertMemoryGrantsAllowedOnOrg', () =>
				assertMemoryGrantsAllowedOnOrg(
					input.db,
					ownerIdFromStored(invite.orgId),
				),
			)
		}
		// Claim the invite before side effects so a concurrent redeem loses the
		// pending→accepted compare-and-set instead of applying access twice.
		{
			const tryExit = yield* Effect.exit(
				Effect.gen(function* () {
					yield* legacy('markInviteAccepted', () =>
						markInviteAccepted({
							db: input.db,
							inviteId: invite.id,
							acceptedByUserId: input.acceptedByUserId,
						}),
					)
				}),
			)
			if (Exit.isFailure(tryExit)) {
				if (Cause.hasInterrupts(tryExit.cause))
					return yield* Effect.failCause(tryExit.cause)
				const error = Cause.squash(tryExit.cause)

				if (
					error instanceof Error &&
					error.message === 'Invite could not be accepted.'
				) {
					return yield* Effect.fail(
						new McpCallerError('This invite was already accepted.'),
					)
				}
				return yield* Effect.fail(error)
			}
		}
		const kind = invite.kind
		switch (kind) {
			case 'membership': {
				const role: OrgRole = invite.role ?? 'member'
				yield* legacy('addOrgMember', () =>
					addOrgMember({
						db: input.db,
						orgId: invite.orgId,
						userId: input.acceptedByUserId,
						role,
						invitedByUserId: invite.invitedByUserId,
						audit: input.audit,
					}),
				)
				for (const teamId of invite.teamIds) {
					yield* legacy('addTeamMember', () =>
						addTeamMember({
							db: input.db,
							orgId: invite.orgId,
							teamId,
							userId: input.acceptedByUserId,
							addedByUserId: invite.invitedByUserId,
							audit: input.audit,
						}),
					)
				}
				if (isSeatRole(role)) {
					yield* legacy('syncSeatsAfterMembershipChange', () =>
						syncSeatsAfterMembershipChange({
							db: input.db,
							env: input.env,
							orgId: invite.orgId,
						}),
					)
				}
				break
			}
			case 'grant': {
				if (!grantTarget) {
					return yield* Effect.fail(
						new McpCallerError('This grant invite is missing a resource.'),
					)
				}
				yield* legacy('upsertGrant', () =>
					upsertGrant({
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
					}),
				)
				break
			}
			default: {
				const exhaustive: never = kind
				return yield* Effect.fail(
					new Error(`Unknown invite kind: ${String(exhaustive)}`),
				)
			}
		}
		yield* legacy('recordOrgAuditEvent', () =>
			recordOrgAuditEvent(input.audit, {
				orgId: invite.orgId,
				action: 'invite.accepted',
				resourceType: 'invite',
				resourceId: invite.id,
				targetUserId: input.acceptedByUserId,
				details: { kind: invite.kind },
			}),
		)
	},
)

/**
 * Rejects a pending invite that can no longer be used, marking a lapsed one
 * expired. Shared by accept and decline.
 */
const assertInvitePending = Effect.fn('access.invites.assertInvitePending')(
	function* (db: D1Database, invite: StoredInvite) {
		if (invite.status === 'revoked') {
			return yield* Effect.fail(new McpCallerError('This invite was revoked.'))
		}
		if (invite.status === 'accepted') {
			return yield* Effect.fail(
				new McpCallerError('This invite was already accepted.'),
			)
		}
		const expiresAtMs = Date.parse(invite.expiresAt)
		if (Number.isNaN(expiresAtMs)) {
			return yield* Effect.fail(
				new Error(`Invite ${invite.id} has expires_at ${invite.expiresAt}.`),
			)
		}
		if (
			invite.status === 'expired' ||
			expiresAtMs <= (yield* Clock.currentTimeMillis)
		) {
			if (invite.status === 'pending') {
				yield* legacy('markInviteExpired', () =>
					markInviteExpired({ db, inviteId: invite.id }),
				)
			}
			return yield* Effect.fail(new McpCallerError('This invite has expired.'))
		}
	},
)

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
export const acceptAddressedInvite = Effect.fn(
	'access.invites.acceptAddressedInvite',
)(function* (input: {
	db: D1Database
	env: Env
	invite: StoredInvite
	user: InviteRecipient
	audit: OrgAuditWriter
}) {
	yield* assertInvitePending(input.db, input.invite)
	assertInviteForRecipient(input.invite, input.user)
	const org = yield* requireLiveOrg(input.db, input.invite.orgId)
	yield* acceptStoredInvite({
		db: input.db,
		env: input.env,
		invite: input.invite,
		acceptedByUserId: input.user.userId,
		audit: input.audit,
	})
	return org
})

/** The recipient turns down a pending invite addressed to them. */
export const declineAddressedInvite = Effect.fn(
	'access.invites.declineAddressedInvite',
)(function* (input: {
	db: D1Database
	invite: StoredInvite
	user: InviteRecipient
	audit: OrgAuditWriter
}) {
	yield* assertInvitePending(input.db, input.invite)
	assertInviteForRecipient(input.invite, input.user)
	yield* legacy('markInviteDeclined', () =>
		markInviteDeclined({
			db: input.db,
			orgId: input.invite.orgId,
			inviteId: input.invite.id,
			declinedByUserId: input.user.userId,
			audit: input.audit,
		}),
	)
})

export const inviteCreateCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'inviteCreate',
		contextRuns: 'deny',
		orgPermission: 'none',
		requiresLivePerson: true,
		description:
			'Invite someone to the organization this request is bound to, by email or username. kind membership needs member:write and adds them with a role (and optional teams). kind grant needs manage access on the resource and gives them a preset or permission list. The token is returned once, with a prompt that tells them to call inviteAccept. Invites expire in 7 days.',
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
			prompt: z.string(),
			warnings: z
				.array(z.string())
				.describe(
					'Share-time warnings, e.g. the package has unmappable credentials this invitee could make its code use once they accept. The invite was still created.',
				),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const user = requireMcpUser(ctx.callerContext)
							const request = requireMcpRequest(ctx.callerContext)
							const db = ctx.env.APP_DB
							const email = optionalInviteeEmail(args.email)
							const username = optionalInviteeUsername(args.username)
							const org = yield* requireLiveOrg(db, request.org.id)
							const kind = args.kind
							let role: OrgRole | null = null
							let teamIds: Array<string> | null = null
							let resourceType: GrantResourceType | null = null
							let resourceId: string | null = null
							let preset: GrantPreset | null = null
							let permissions: Array<OrgPermission> | null = null
							switch (kind) {
								case 'membership': {
									yield* legacy('authorize', () =>
										authorize({ env: ctx.env, request }, 'member:write'),
									)
									if (
										yield* legacy('isPersonalOrg', () =>
											isPersonalOrg(db, request.org.id),
										)
									) {
										return yield* Effect.fail(
											new McpCallerError(
												'Membership for your personal organization is managed with your account. Create a team organization to invite people.',
											),
										)
									}
									if (args.resource_type || args.resource_id || args.preset) {
										return yield* Effect.fail(
											new McpCallerError(
												'Membership invites do not take a resource or preset. Use kind grant for that.',
											),
										)
									}
									if (args.permissions && args.permissions.length > 0) {
										return yield* Effect.fail(
											new McpCallerError(
												'Membership invites do not take a permission list.',
											),
										)
									}
									role = args.role ?? 'member'
									const inviteDenial = inviteRoleDenial({
										actor: yield* legacy('computeEffectivePermissions', () =>
											computeEffectivePermissions({
												env: ctx.env,
												request,
											}),
										),
										role,
									})
									if (inviteDenial)
										return yield* Effect.fail(new McpCallerError(inviteDenial))
									const ids = args.team_ids ?? []
									yield* assertTeamsInOrg(db, request.org.id, ids)
									teamIds = ids.length > 0 ? ids : null
									break
								}
								case 'grant': {
									if (
										args.role ||
										(args.team_ids && args.team_ids.length > 0)
									) {
										return yield* Effect.fail(
											new McpCallerError(
												'Grant invites do not take a role or teams. Use kind membership for that.',
											),
										)
									}
									if (!args.resource_type || !args.resource_id) {
										return yield* Effect.fail(
											new McpCallerError(
												'Grant invites need resource_type and resource_id.',
											),
										)
									}
									permissions = readPermissionList(args.permissions)
									requirePresetOrPermissions({
										preset: args.preset,
										permissions,
									})
									const target = yield* resolveGrantTarget(ctx, {
										type: args.resource_type,
										id: args.resource_id,
									})
									const scoped = yield* authorizeGrantTarget(
										ctx,
										target.resourceType,
										target.resourceId,
									)
									const resolved = yield* resolveAuthorizedGrantPermissions(
										ctx,
										{
											family: scoped.family,
											preset: args.preset,
											permissions,
										},
									)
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
									return yield* Effect.fail(
										new Error(`Unknown invite kind: ${String(exhaustive)}`),
									)
								}
							}
							const token = generateInviteToken()
							const tokenHash = yield* hashInviteToken(token)
							const created = yield* legacy('createInvite', () =>
								createInvite({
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
								}),
							)
							const invite = yield* legacy('getInviteById', () =>
								getInviteById({
									db,
									orgId: request.org.id,
									inviteId: created.id,
								}),
							)
							if (!invite)
								return yield* Effect.fail(new Error('Invite was not saved.'))
							const warnings =
								invite.kind === 'grant' &&
								invite.resourceType === 'package' &&
								invite.resourceId
									? yield* unmappableCredentialGrantWarnings({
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
							return {
								invite: toInvitePayload(invite, org.slug),
								token,
								prompt: inviteAcceptPrompt({ orgSlug: org.slug, token }),
								warnings,
							}
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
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
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { user, request, db } = yield* requireOrgPermission(
								ctx,
								'org:read',
							)
							const tokenHash = yield* hashInviteToken(args.token)
							const invite = yield* legacy('getInviteByTokenHash', () =>
								getInviteByTokenHash(db, tokenHash),
							)
							if (
								!invite ||
								!(yield* legacy('timingSafeEqualString', () =>
									timingSafeEqualString(invite.tokenHash, tokenHash),
								))
							) {
								return yield* Effect.fail(
									new McpCallerError('Invite token is not valid.'),
								)
							}
							const org = yield* acceptAddressedInvite({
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
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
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
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const request = requireMcpRequest(ctx.callerContext)
							const db = ctx.env.APP_DB
							const invite = yield* legacy('getInviteById', () =>
								getInviteById({
									db,
									orgId: request.org.id,
									inviteId: args.invite_id,
								}),
							)
							if (!invite) {
								return yield* Effect.fail(
									new McpCallerError(
										'Invite was not found in this organization.',
									),
								)
							}
							const kind = invite.kind
							switch (kind) {
								case 'membership':
									yield* legacy('authorize', () =>
										authorize({ env: ctx.env, request }, 'member:write'),
									)
									break
								case 'grant': {
									if (!invite.resourceType || !invite.resourceId) {
										return yield* Effect.fail(
											new McpCallerError(
												'This grant invite is missing a resource.',
											),
										)
									}
									yield* authorizeGrantRevoke(
										ctx,
										invite.resourceType,
										invite.resourceId,
									)
									break
								}
								default: {
									const exhaustive: never = kind
									return yield* Effect.fail(
										new Error(`Unknown invite kind: ${String(exhaustive)}`),
									)
								}
							}
							yield* legacy('markInviteRevoked', () =>
								markInviteRevoked({
									db,
									orgId: request.org.id,
									inviteId: invite.id,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							return { invite_id: invite.id, status: 'revoked' as const }
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)
