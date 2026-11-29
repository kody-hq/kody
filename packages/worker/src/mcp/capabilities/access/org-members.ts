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
import { z } from 'zod'
import { orgProfileVisibilitySchema } from '#worker/orgs/org-profile-visibility-schema.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import {
	isSeatRole,
	removalDenial,
	roleChangeDenial,
} from '#worker/orgs/admin-role-rules.ts'
import { createOrg, updateOrgMemberRole } from '#worker/orgs/access-writes.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	onMemberSoftRemoved,
	readTombstonedOrgMembership,
} from '#worker/orgs/member-offboarding.ts'
import { assertCanAcceptFreeOrgOwnership } from '#worker/orgs/billing.ts'
import { listOrgMembers } from '#worker/orgs/org-members-list.ts'
import { syncSeatsAfterMembershipChange } from '#worker/orgs/seat-sync-after-membership.ts'
import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import {
	orgRoleSchema,
	requireLiveOrg,
	requireOrgPermission,
	resolvePersonId,
	rethrowAccessError,
} from './shared.ts'

function seatRole(role: string) {
	return isSeatRole(role)
}

const liveMembership = Effect.fn('access.org-members.liveMembership')(
	function* (db: D1Database, orgId: string, userId: string) {
		return yield* outbound(
			'access.org-members.first',
			() =>
				db
					.prepare(
						`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
					)
					.bind(orgId, userId)
					.first<{ role: string }>(),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
	},
)

const liveOwnerCount = Effect.fn('access.org-members.liveOwnerCount')(
	function* (db: D1Database, orgId: string) {
		const row = yield* outbound(
			'access.org-members.first',
			() =>
				db
					.prepare(
						`SELECT COUNT(*) AS count FROM org_memberships
			 WHERE org_id = ? AND role = 'owner' AND deleted_at IS NULL`,
					)
					.bind(orgId)
					.first<{ count: number }>(),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		return Number(row?.count ?? 0)
	},
)

export const orgCreateCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'orgCreate',
		contextRuns: 'deny',
		orgPermission: 'org:write',
		description:
			'Create an organization you own. The slug becomes the permanent handle (kody.codes/@<slug>) and cannot be changed later; only the display name can. The id is new and separate from your personal organization. Calls that change the new organization need a request bound to it.',
		keywords: ['org', 'organization', 'create', 'team'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			slug: z
				.string()
				.min(1)
				.describe(
					'Public handle for the organization, lowercased. Permanent: it cannot be changed after creation, so pick it deliberately. The org lives at kody.codes/@<slug>.',
				),
			display_name: z.string().min(1).optional(),
			profile_visibility: orgProfileVisibilitySchema
				.optional()
				.describe(
					'Who can see kody.codes/@<slug>: public (default) shows the name, photo, bio, and public packages to everyone; private shows it only to members. Members are never listed. Change it later with orgUpdate.',
				),
		}),
		outputSchema: z.object({
			org: z.object({
				id: z.string(),
				slug: z.string(),
				display_name: z.string(),
				profile_visibility: orgProfileVisibilitySchema,
			}),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { user, request, db } = yield* requireOrgPermission(
								ctx,
								'org:write',
							)
							const created = yield* legacy('createOrg', () =>
								createOrg({
									db,
									env: ctx.env,
									slug: args.slug,
									displayName: args.display_name,
									profileVisibility: args.profile_visibility,
									createdByUserId: user.userId,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							const org = yield* requireLiveOrg(db, created.id)
							return {
								org: {
									id: org.id,
									slug: org.slug,
									display_name: org.display_name ?? org.slug,
									profile_visibility: created.profileVisibility,
								},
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

export const orgMemberListCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'orgMemberList',
		contextRuns: 'allow',
		orgPermission: 'member:read',
		description:
			'List live members of the organization this request is bound to, with username, display name, and role.',
		keywords: ['member', 'members', 'list', 'role'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({}),
		outputSchema: z.object({
			members: z.array(
				z.object({
					user_id: z.string(),
					username: z.string().nullable(),
					display_name: z.string().nullable(),
					avatar_url: z.string().nullable(),
					role: orgRoleSchema,
				}),
			),
		}),
		handler(_args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { db, request } = yield* requireOrgPermission(
								ctx,
								'member:read',
							)
							const members = yield* legacy('listOrgMembers', () =>
								listOrgMembers(db, request.org.id),
							)
							return {
								members: members.map((member) => ({
									user_id: member.userId,
									username: member.username,
									display_name: member.displayName,
									avatar_url: member.username
										? buildUserAvatarUrl({
												username: member.username,
												avatarKey: member.avatarKey,
											})
										: null,
									role: member.role,
								})),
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

export const orgMemberUpdateCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'orgMemberUpdate',
		contextRuns: 'deny',
		orgPermission: 'member:write',
		requiresLivePerson: true,
		description:
			'Change the role of a live member of the organization this request is bound to. Only an Owner can grant or change the Owner role. Only an Owner or Admin can grant or change the Admin role. The last Owner cannot be demoted.',
		keywords: ['member', 'role', 'owner', 'admin', 'billing'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			user_id: z.string().min(1).optional(),
			username: z.string().min(1).optional(),
			role: orgRoleSchema,
		}),
		outputSchema: z.object({
			user_id: z.string(),
			role: orgRoleSchema,
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { request, db } = yield* requireOrgPermission(
								ctx,
								'member:write',
							)
							const userId = yield* resolvePersonId(db, {
								userId: args.user_id,
								username: args.username,
							})
							const membership = yield* liveMembership(
								db,
								request.org.id,
								userId,
							)
							if (!membership) {
								return yield* Effect.fail(
									new McpCallerError(
										'That person is not a member of this organization.',
									),
								)
							}
							const roleDenial = roleChangeDenial({
								actor: yield* legacy('computeEffectivePermissions', () =>
									computeEffectivePermissions({ env: ctx.env, request }),
								),
								currentRole: membership.role,
								nextRole: args.role,
							})
							if (roleDenial)
								return yield* Effect.fail(new McpCallerError(roleDenial))
							const demotingOwner =
								membership.role === 'owner' && args.role !== 'owner'
							if (demotingOwner) {
								const owners = yield* liveOwnerCount(db, request.org.id)
								if (owners <= 1) {
									return yield* Effect.fail(
										new McpCallerError('The last Owner cannot be demoted.'),
									)
								}
							}
							if (args.role === 'owner' && membership.role !== 'owner') {
								yield* legacy('assertCanAcceptFreeOrgOwnership', () =>
									assertCanAcceptFreeOrgOwnership({
										db,
										orgId: request.org.id,
										userId,
									}),
								)
							}
							yield* legacy('updateOrgMemberRole', () =>
								updateOrgMemberRole({
									db,
									orgId: request.org.id,
									userId,
									role: args.role,
									protectLastOwner: demotingOwner,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							if (seatRole(membership.role) !== seatRole(args.role)) {
								yield* legacy('syncSeatsAfterMembershipChange', () =>
									syncSeatsAfterMembershipChange({
										db,
										env: ctx.env,
										orgId: request.org.id,
									}),
								)
							}
							return { user_id: userId, role: args.role }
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

export const orgMemberRemoveCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'orgMemberRemove',
		contextRuns: 'deny',
		orgPermission: 'member:delete',
		requiresLivePerson: true,
		description:
			'Remove a member from the organization this request is bound to. Revokes org-bound credentials, disconnects integrations they connected, and keeps their jobs running, the same as when they leave. A retry finishes that cleanup when the membership is already tombstoned. Their team memberships in this organization end too. The last Owner cannot be removed.',
		keywords: ['member', 'remove', 'kick'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			user_id: z.string().min(1).optional(),
			username: z.string().min(1).optional(),
		}),
		outputSchema: z.object({
			user_id: z.string(),
			removed: z.literal(true),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { db, request } = yield* requireOrgPermission(
								ctx,
								'member:delete',
							)
							const userId = yield* resolvePersonId(db, {
								userId: args.user_id,
								username: args.username,
							})
							const membership = yield* liveMembership(
								db,
								request.org.id,
								userId,
							)
							if (!membership) {
								const tombstone = yield* legacy(
									'readTombstonedOrgMembership',
									() =>
										readTombstonedOrgMembership({
											db,
											orgId: request.org.id,
											userId,
										}),
								)
								if (!tombstone) {
									return yield* Effect.fail(
										new McpCallerError(
											'That person is not a member of this organization.',
										),
									)
								}
								const tombstoneDenial = removalDenial({
									actor: yield* legacy('computeEffectivePermissions', () =>
										computeEffectivePermissions({ env: ctx.env, request }),
									),
									targetRole: tombstone.role,
								})
								if (tombstoneDenial)
									return yield* Effect.fail(new McpCallerError(tombstoneDenial))
								yield* legacy('onMemberSoftRemoved', () =>
									onMemberSoftRemoved({
										env: ctx.env,
										orgId: request.org.id,
										userId,
										deletedAt: tombstone.deletedAt,
										resume: true,
										audit: orgAuditWriterFromRequest(ctx.env, request),
									}),
								)
								if (seatRole(tombstone.role)) {
									yield* legacy('syncSeatsAfterMembershipChange', () =>
										syncSeatsAfterMembershipChange({
											db,
											env: ctx.env,
											orgId: request.org.id,
										}),
									)
								}
								return { user_id: userId, removed: true as const }
							}
							const removeDenial = removalDenial({
								actor: yield* legacy('computeEffectivePermissions', () =>
									computeEffectivePermissions({ env: ctx.env, request }),
								),
								targetRole: membership.role,
							})
							if (removeDenial)
								return yield* Effect.fail(new McpCallerError(removeDenial))
							const removingOwner = membership.role === 'owner'
							if (removingOwner) {
								const owners = yield* liveOwnerCount(db, request.org.id)
								if (owners <= 1) {
									return yield* Effect.fail(
										new McpCallerError('The last Owner cannot be removed.'),
									)
								}
							}
							const deletedAt = new Date(
								yield* Clock.currentTimeMillis,
							).toISOString()
							yield* legacy('onMemberSoftRemoved', () =>
								onMemberSoftRemoved({
									env: ctx.env,
									orgId: request.org.id,
									userId,
									deletedAt,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							if (seatRole(membership.role)) {
								yield* legacy('syncSeatsAfterMembershipChange', () =>
									syncSeatsAfterMembershipChange({
										db,
										env: ctx.env,
										orgId: request.org.id,
									}),
								)
							}
							return { user_id: userId, removed: true as const }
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
