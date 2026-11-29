import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Accepting an invite link. Membership links keep their original behavior;
 * team and package links are single use per person and never remove access
 * the person already has.
 */
import { hasOwnerAuthority } from '#worker/authorization/authorize.ts'
import {
	resolveGrantPermissions,
	type GrantPreset,
} from '@kody-internal/shared/grant-presets.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import {
	compileAccessForActor,
	resourceGrantKey,
} from '#worker/authorization/access-compile.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { isOrgActive } from '#worker/orgs/repo.ts'
import { addOrgMember, addTeamMember, upsertGrant } from './access-writes.ts'
import { assertCompedSeatAvailable, CompedSeatLimitError } from './billing.ts'
import {
	emailMatchesInviteLinkDomains,
	getInviteLinkByTokenHash,
	inviteLinkBlockMessage,
	inviteLinkIsRedeemable,
	targetIsLive,
	targetNeedsTeamOrg,
	type InviteLinkRedeemBlockReason,
	type InviteLinkRole,
	type InviteLinkTarget,
	type StoredInviteLink,
} from './invite-links.ts'
import { recordOrgAuditEvent, type OrgAuditWriter } from './org-audit.ts'
import { syncSeatsAfterMembershipChange } from './seat-sync-after-membership.ts'

export const hasRedeemedInviteLink = Effect.fn(
	'orgs/invite-link-redeem.hasRedeemedInviteLink',
)(function* (db: D1Database, linkId: string, userId: string) {
	const row = yield* d1(
		'orgs/invite-link-redeem.hasRedeemedInviteLink.first',
		() =>
			db
				.prepare(
					`SELECT 1 AS ok FROM org_invite_link_redemptions
			 WHERE link_id = ? AND user_id = ?`,
				)
				.bind(linkId, userId)
				.first<{ ok: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return Boolean(row)
})

const claimInviteLinkUse = Effect.fn(
	'orgs/invite-link-redeem.claimInviteLinkUse',
)(function* (input: {
	db: D1Database
	linkId: string
	userId: string
	nowIso: string
}): Effect.fn.Return<'claimed' | 'already' | 'unavailable', unknown> {
	if (yield* hasRedeemedInviteLink(input.db, input.linkId, input.userId)) {
		return 'already'
	}

	const insert = yield* d1(
		'orgs/invite-link-redeem.claimInviteLinkUse.run',
		() =>
			input.db
				.prepare(
					`INSERT OR IGNORE INTO org_invite_link_redemptions (
				link_id, user_id, created_at
			) VALUES (?, ?, ?)`,
				)
				.bind(input.linkId, input.userId, input.nowIso)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((insert.meta?.changes ?? 0) === 0) return 'already'

	const bumped = yield* d1(
		'orgs/invite-link-redeem.claimInviteLinkUse.run',
		() =>
			input.db
				.prepare(
					`UPDATE org_invite_links
			 SET use_count = use_count + 1,
			     last_used_at = ?
			 WHERE id = ?
			   AND status = 'active'
			   AND expires_at > ?
			   AND (max_uses IS NULL OR use_count < max_uses)`,
				)
				.bind(input.nowIso, input.linkId, input.nowIso)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((bumped.meta?.changes ?? 0) === 0) {
		yield* d1('orgs/invite-link-redeem.claimInviteLinkUse.run', () =>
			input.db
				.prepare(
					`DELETE FROM org_invite_link_redemptions
				 WHERE link_id = ? AND user_id = ?`,
				)
				.bind(input.linkId, input.userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return 'unavailable'
	}
	return 'claimed'
})

/**
 * A link keeps working only while its creator could still make it. A
 * membership link needs member:write. A team link needs team:write and member:write. A package link needs Manage
 * on that package, which an outside collaborator can hold through a grant.
 */
export const inviteLinkCreatorStillValid = Effect.fn(
	'orgs/invite-link-redeem.inviteLinkCreatorStillValid',
)(function* (db: D1Database, link: InviteLinkCreatorCheck) {
	const role = yield* liveMembershipRole(db, link.orgId, link.createdByUserId)
	const target = link.target
	switch (target.kind) {
		case 'membership': {
			if (role == null) return false
			const access = yield* creatorAccess(db, link, role)
			return (
				hasOwnerAuthority(access) || access.orgPermissions.has('member:write')
			)
		}
		case 'team': {
			if (role == null) return false
			const access = yield* creatorAccess(db, link, role)
			return (
				hasOwnerAuthority(access) ||
				(access.orgPermissions.has('team:write') &&
					access.orgPermissions.has('member:write'))
			)
		}
		case 'resource': {
			const access = yield* creatorAccess(db, link, role)
			if (hasOwnerAuthority(access)) return true
			if (access.orgPermissions.has('package:manage_access')) return true
			return (
				access.resourcePermissions
					.get(resourceGrantKey(target.resourceType, target.resourceId))
					?.has('package:manage_access') ?? false
			)
		}
		default: {
			const exhaustive: never = target
			return yield* Effect.fail(
				new Error(`Unknown invite link target: ${String(exhaustive)}`),
			)
		}
	}
})

type InviteLinkCreatorCheck = Pick<
	StoredInviteLink,
	'orgId' | 'createdByUserId' | 'target'
>

const creatorAccess = Effect.fn('orgs/invite-link-redeem.creatorAccess')(
	function* (
		db: D1Database,
		link: InviteLinkCreatorCheck,
		role: OrgRole | null,
	) {
		return yield* compileAccessForActor({
			db,
			orgId: ownerIdFromStored(link.orgId),
			userId: link.createdByUserId,
			role,
		})
	},
)

function seatRole(role: OrgRole) {
	return role === 'owner' || role === 'admin' || role === 'member'
}

const liveMembershipRole = Effect.fn(
	'orgs/invite-link-redeem.liveMembershipRole',
)(function* (
	db: D1Database,
	orgId: string,
	userId: string,
): Effect.fn.Return<OrgRole | null, unknown> {
	const row = yield* d1(
		'orgs/invite-link-redeem.liveMembershipRole.first',
		() =>
			db
				.prepare(
					`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(orgId, userId)
				.first<{ role: OrgRole }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.role ?? null
})

const isLiveTeamMember = Effect.fn('orgs/invite-link-redeem.isLiveTeamMember')(
	function* (db: D1Database, teamId: string, userId: string) {
		const row = yield* d1(
			'orgs/invite-link-redeem.isLiveTeamMember.first',
			() =>
				db
					.prepare(
						`SELECT 1 AS ok FROM team_members
			 WHERE team_id = ? AND user_id = ? AND deleted_at IS NULL`,
					)
					.bind(teamId, userId)
					.first<{ ok: number }>(),
		).pipe(Effect.mapError(outboundCause))
		return Boolean(row)
	},
)

const directUserGrant = Effect.fn('orgs/invite-link-redeem.directUserGrant')(
	function* (
		db: D1Database,
		orgId: string,
		target: Extract<InviteLinkTarget, { kind: 'resource' }>,
		userId: string,
	): Effect.fn.Return<
		{ id: string; permissions: Array<OrgPermission> } | null,
		unknown
	> {
		const grant = yield* Effect.gen(function* () {
			const outboundArg1 = yield* Clock.currentTimeMillis
			return yield* d1('orgs/invite-link-redeem.directUserGrant.first', () =>
				db
					.prepare(
						`SELECT id FROM grants
			 WHERE org_id = ?
			   AND resource_type = ?
			   AND resource_id = ?
			   AND subject_type = 'user'
			   AND subject_id = ?
			   AND deleted_at IS NULL
			   AND (expires_at IS NULL OR expires_at > ?)
			 LIMIT 1`,
					)
					.bind(
						orgId,
						target.resourceType,
						target.resourceId,
						userId,
						new Date(outboundArg1).toISOString(),
					)
					.first<{ id: string }>(),
			).pipe(Effect.mapError(outboundCause))
		})
		if (!grant) return null
		const permissions = yield* d1(
			'orgs/invite-link-redeem.directUserGrant.all',
			() =>
				db
					.prepare(
						`SELECT permission FROM grant_permissions WHERE grant_id = ?`,
					)
					.bind(grant.id)
					.all<{ permission: OrgPermission }>(),
		).pipe(Effect.mapError(outboundCause))
		return {
			id: grant.id,
			permissions: (permissions.results ?? []).map((row) => row.permission),
		}
	},
)

function presetPermissions(preset: GrantPreset) {
	return resolveGrantPermissions({
		family: 'package',
		preset,
		permissions: null,
	})
}

/**
 * The grant a package link should leave in place: the link's preset merged
 * into any direct grant the person already holds. Accepting never removes a
 * permission, so a Manage collaborator who opens a Use link keeps Manage.
 * `null` when nothing would change.
 */
const plannedResourceGrant = Effect.fn(
	'orgs/invite-link-redeem.plannedResourceGrant',
)(function* (
	db: D1Database,
	orgId: string,
	target: Extract<InviteLinkTarget, { kind: 'resource' }>,
	userId: string,
): Effect.fn.Return<
	| { preset: GrantPreset; permissions: null }
	| { preset: null; permissions: Array<OrgPermission> }
	| null,
	unknown
> {
	const wanted = presetPermissions(target.preset)
	const existing = yield* directUserGrant(db, orgId, target, userId)
	if (!existing) return { preset: target.preset, permissions: null }
	const held = new Set(existing.permissions)
	if (wanted.every((permission) => held.has(permission))) return null
	const union = new Set<OrgPermission>([...existing.permissions, ...wanted])
	if (union.size === wanted.length) {
		return { preset: target.preset, permissions: null }
	}
	return { preset: null, permissions: [...union].sort() }
})

/**
 * True when accepting would change nothing for this person: they already
 * hold what the link gives (Owners already hold every package permission).
 */
export const inviteLinkAlreadySatisfied = Effect.fn(
	'orgs/invite-link-redeem.inviteLinkAlreadySatisfied',
)(function* (db: D1Database, link: StoredInviteLink, userId: string) {
	const role = yield* liveMembershipRole(db, link.orgId, userId)
	const target = link.target
	switch (target.kind) {
		case 'membership': {
			if (role == null) return false
			for (const teamId of yield* liveDefaultTeamIds(
				db,
				link.orgId,
				link.teamIds,
			)) {
				if (!(yield* isLiveTeamMember(db, teamId, userId))) return false
			}
			return true
		}
		case 'team':
			return (
				role != null && (yield* isLiveTeamMember(db, target.teamId, userId))
			)
		case 'resource':
			if (role === 'owner' || role === 'admin') return true
			return (
				(yield* plannedResourceGrant(db, link.orgId, target, userId)) == null
			)
		default: {
			const exhaustive: never = target
			return yield* Effect.fail(
				new Error(`Unknown invite link target: ${String(exhaustive)}`),
			)
		}
	}
})

export type RedeemInviteLinkResult =
	| {
			ok: true
			/** The person already had everything the link gives. */
			alreadyMember: boolean
			role: InviteLinkRole | null
			target: InviteLinkTarget
			orgId: string
	  }
	| { ok: false; reason: InviteLinkRedeemBlockReason; error: string }

function blocked(reason: InviteLinkRedeemBlockReason): RedeemInviteLinkResult {
	return { ok: false, reason, error: inviteLinkBlockMessage(reason) }
}

export type InviteLinkTargetBlockReason = Extract<
	InviteLinkRedeemBlockReason,
	| 'revoked'
	| 'expired'
	| 'exhausted'
	| 'personal_org'
	| 'org_inactive'
	| 'target_gone'
>

/**
 * Checks that do not depend on who is accepting. The join page uses the same
 * checks so it never shows an Accept button for a link that cannot work.
 */
export const inviteLinkTargetBlock = Effect.fn(
	'orgs/invite-link-redeem.inviteLinkTargetBlock',
)(function* (
	db: D1Database,
	link: StoredInviteLink,
	nowIso?: string,
): Effect.fn.Return<InviteLinkTargetBlockReason | null, unknown> {
	nowIso ??= new Date(yield* Clock.currentTimeMillis).toISOString()

	const availability = yield* inviteLinkIsRedeemable(link, nowIso)
	if (availability) return availability
	if (
		targetNeedsTeamOrg(link.target) &&
		(yield* isPersonalOrg(db, link.orgId))
	) {
		return 'personal_org'
	}
	if (!(yield* isOrgActive(db, link.orgId))) return 'org_inactive'
	if (!(yield* targetIsLive(db, link.orgId, link.target))) return 'target_gone'
	return null
})

export const redeemOrgInviteLink = Effect.fn(
	'orgs/invite-link-redeem.redeemOrgInviteLink',
)(function* (input: {
	db: D1Database
	env: Env
	link: StoredInviteLink
	user: {
		userId: string
		email: string
		emailVerified: boolean
	}
	audit: OrgAuditWriter
}): Effect.fn.Return<RedeemInviteLinkResult, unknown> {
	const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
	const { link } = input
	const linkBlock = yield* inviteLinkTargetBlock(input.db, link, nowIso)
	if (linkBlock) return blocked(linkBlock)
	if (!(yield* inviteLinkCreatorStillValid(input.db, link))) {
		return blocked('inviter_gone')
	}
	if (link.allowedEmailDomains.length > 0) {
		if (!input.user.emailVerified) return blocked('unverified_email')
		if (
			!emailMatchesInviteLinkDomains(input.user.email, link.allowedEmailDomains)
		) {
			return blocked('domain')
		}
	}
	const target = link.target
	switch (target.kind) {
		case 'membership':
			return yield* seatLimitBlocked(() =>
				redeemMembershipLink({ ...input, target, nowIso }),
			)
		case 'team':
			return yield* seatLimitBlocked(() =>
				redeemTeamLink({ ...input, target, nowIso }),
			)
		case 'resource':
			return yield* redeemResourceLink({ ...input, target, nowIso })
		default: {
			const exhaustive: never = target
			return yield* Effect.fail(
				new Error(`Unknown invite link target: ${String(exhaustive)}`),
			)
		}
	}
})

const seatLimitBlocked = Effect.fn('orgs/invite-link-redeem.seatLimitBlocked')(
	function* (
		redeem: () => Effect.Effect<RedeemInviteLinkResult, unknown>,
	): Effect.fn.Return<RedeemInviteLinkResult, unknown> {
		return yield* Effect.suspend(redeem).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					if (error instanceof CompedSeatLimitError) {
						return {
							ok: false as const,
							reason: 'seat_limit' as const,
							error: error.message,
						}
					}
					return yield* Effect.fail(error)
				}),
			),
		)
	},
)

type RedeemInput<Target extends InviteLinkTarget> = {
	db: D1Database
	env: Env
	link: StoredInviteLink
	target: Target
	user: { userId: string }
	audit: OrgAuditWriter
	nowIso: string
}

const blockedAfterUnavailableClaim = Effect.fn(
	'orgs/invite-link-redeem.blockedAfterUnavailableClaim',
)(function* (db: D1Database, link: StoredInviteLink, nowIso: string) {
	const refreshed = yield* getInviteLinkByTokenHash(db, link.tokenHash)
	return blocked(
		refreshed == null
			? 'invalid'
			: ((yield* inviteLinkIsRedeemable(refreshed, nowIso)) ?? 'exhausted'),
	)
})

const recordJoined = Effect.fn('orgs/invite-link-redeem.recordJoined')(
	function* (
		input: RedeemInput<InviteLinkTarget>,
		details: Record<string, unknown>,
	) {
		yield* recordOrgAuditEvent(input.audit, {
			orgId: input.link.orgId,
			action: 'invite_link.joined',
			resourceType: 'invite_link',
			resourceId: input.link.id,
			targetUserId: input.user.userId,
			details: { ...details, linkId: input.link.id },
		})
	},
)

const liveDefaultTeamIds = Effect.fn(
	'orgs/invite-link-redeem.liveDefaultTeamIds',
)(function* (db: D1Database, orgId: string, teamIds: ReadonlyArray<string>) {
	const liveTeamIds: Array<string> = []
	for (const teamId of teamIds) {
		const team = yield* d1(
			'orgs/invite-link-redeem.liveDefaultTeamIds.first',
			() =>
				db
					.prepare(
						`SELECT id FROM teams
				 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
					)
					.bind(teamId, orgId)
					.first<{ id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		if (team) liveTeamIds.push(team.id)
	}
	return liveTeamIds
})

const addLiveDefaultTeams = Effect.fn(
	'orgs/invite-link-redeem.addLiveDefaultTeams',
)(function* (
	input: RedeemInput<Extract<InviteLinkTarget, { kind: 'membership' }>>,
	liveTeamIds: ReadonlyArray<string>,
) {
	for (const teamId of liveTeamIds) {
		yield* addTeamMember({
			db: input.db,
			orgId: input.link.orgId,
			teamId,
			userId: input.user.userId,
			addedByUserId: input.link.createdByUserId,
			audit: input.audit,
		})
	}
})

const redeemMembershipLink = Effect.fn(
	'orgs/invite-link-redeem.redeemMembershipLink',
)(function* (
	input: RedeemInput<Extract<InviteLinkTarget, { kind: 'membership' }>>,
): Effect.fn.Return<RedeemInviteLinkResult, unknown> {
	const { db, link, target, user } = input
	const success = (alreadyMember: boolean): RedeemInviteLinkResult => ({
		ok: true,
		alreadyMember,
		role: target.role,
		target,
		orgId: link.orgId,
	})
	const liveTeamIds = yield* liveDefaultTeamIds(db, link.orgId, link.teamIds)
	const finishMembershipAccess = Effect.fn(
		'orgs/invite-link-redeem.finishMembershipAccess',
	)(function* () {
		yield* addLiveDefaultTeams(input, liveTeamIds)
		// Seat sync sits after teams. A prior attempt may have added the
		// member and then failed before sync; retries must still catch up.
		if (seatRole(target.role)) {
			yield* syncSeatsAfterMembershipChange({
				db,
				env: input.env,
				orgId: link.orgId,
			})
		}
	})
	// Already in the org: still apply missing default teams. A prior attempt
	// may have granted membership and then failed mid-team-write; releasing
	// the claim would leave a member with no redemption and no teams.
	if (yield* liveMembershipRole(db, link.orgId, user.userId)) {
		yield* finishMembershipAccess()
		return success(true)
	}

	// Refuse a full comped seat cap before claiming, so a doomed join never
	// holds the link's last use.
	if (seatRole(target.role)) {
		yield* assertCompedSeatAvailable(db, link.orgId, user.userId)
	}
	const claimed = yield* claimInviteLinkUse({
		db,
		linkId: link.id,
		userId: user.userId,
		nowIso: input.nowIso,
	})
	if (claimed === 'unavailable') {
		return yield* blockedAfterUnavailableClaim(db, link, input.nowIso)
	}

	const alreadyRedeemed = claimed === 'already'
	if (
		alreadyRedeemed &&
		(yield* liveMembershipRole(db, link.orgId, user.userId))
	) {
		yield* finishMembershipAccess()
		return success(true)
	}

	const writeMembership = Effect.fn('orgs/invite-link-redeem.writeMembership')(
		function* () {
			yield* addOrgMember({
				db,
				orgId: link.orgId,
				userId: user.userId,
				role: target.role,
				invitedByUserId: link.createdByUserId,
				audit: input.audit,
			})
			yield* finishMembershipAccess()
		},
	)
	if (alreadyRedeemed) {
		yield* writeMembership()
	} else {
		yield* Effect.gen(function* () {
			yield* writeMembership()
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					// Do not release after a partial grant: membership would remain
					// while the claim disappears, and retries would skip team writes.
					if (!(yield* liveMembershipRole(db, link.orgId, user.userId))) {
						yield* releaseClaim({ ...input, target })
					}
					return yield* Effect.fail(error)
				}),
			),
		)
	}
	if (!alreadyRedeemed) {
		yield* recordJoined(input, {
			role: target.role,
			teamIds: liveTeamIds,
		})
	}
	return success(false)
})

/**
 * Team and package links are spent per person: someone removed from the team
 * or package after accepting cannot add themselves back with the same link.
 * (Membership links keep their original rejoin behavior.)
 */
const claimSingleUse = Effect.fn('orgs/invite-link-redeem.claimSingleUse')(
	function* (
		input: RedeemInput<InviteLinkTarget>,
	): Effect.fn.Return<RedeemInviteLinkResult | null, unknown> {
		const claimed = yield* claimInviteLinkUse({
			db: input.db,
			linkId: input.link.id,
			userId: input.user.userId,
			nowIso: input.nowIso,
		})
		if (claimed === 'already') return blocked('already_used')
		if (claimed === 'unavailable') {
			return yield* blockedAfterUnavailableClaim(
				input.db,
				input.link,
				input.nowIso,
			)
		}
		return null
	},
)

/**
 * Gives back a claimed use when the access write after it fails, so the
 * person can retry and a one-use link is not spent on nothing.
 */
const withClaimReleasedOnFailure = Effect.fn(
	'orgs/invite-link-redeem.withClaimReleasedOnFailure',
)(function* <T>(
	input: RedeemInput<InviteLinkTarget>,
	write: () => Effect.Effect<T, unknown>,
): Effect.fn.Return<T, unknown> {
	return yield* Effect.suspend(write).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				yield* releaseClaim(input)
				return yield* Effect.fail(error)
			}),
		),
	)
})

const releaseClaim = Effect.fn('orgs/invite-link-redeem.releaseClaim')(
	function* (input: RedeemInput<InviteLinkTarget>) {
		yield* d1('orgs/invite-link-redeem.releaseClaim.batch', () =>
			input.db.batch([
				input.db
					.prepare(
						`DELETE FROM org_invite_link_redemptions
					 WHERE link_id = ? AND user_id = ?`,
					)
					.bind(input.link.id, input.user.userId),
				input.db
					.prepare(
						`UPDATE org_invite_links
					 SET use_count = MAX(use_count - 1, 0)
					 WHERE id = ?`,
					)
					.bind(input.link.id),
			]),
		).pipe(Effect.mapError(outboundCause))
	},
)

const redeemTeamLink = Effect.fn('orgs/invite-link-redeem.redeemTeamLink')(
	function* (
		input: RedeemInput<Extract<InviteLinkTarget, { kind: 'team' }>>,
	): Effect.fn.Return<RedeemInviteLinkResult, unknown> {
		const { db, link, target, user } = input
		const success = (alreadyMember: boolean): RedeemInviteLinkResult => ({
			ok: true,
			alreadyMember,
			role: 'member',
			target,
			orgId: link.orgId,
		})
		const role = yield* liveMembershipRole(db, link.orgId, user.userId)
		if (role && (yield* isLiveTeamMember(db, target.teamId, user.userId))) {
			return success(true)
		}
		if (!role && !(yield* hasRedeemedInviteLink(db, link.id, user.userId))) {
			yield* assertCompedSeatAvailable(db, link.orgId, user.userId)
		}
		const claimBlock = yield* claimSingleUse(input)
		if (claimBlock) return claimBlock
		yield* withClaimReleasedOnFailure(
			input,
			Effect.fnUntraced(function* () {
				if (!role) {
					yield* addOrgMember({
						db,
						orgId: link.orgId,
						userId: user.userId,
						role: 'member',
						invitedByUserId: link.createdByUserId,
						audit: input.audit,
					})
					yield* syncSeatsAfterMembershipChange({
						db,
						env: input.env,
						orgId: link.orgId,
					})
				}
				yield* addTeamMember({
					db,
					orgId: link.orgId,
					teamId: target.teamId,
					userId: user.userId,
					addedByUserId: link.createdByUserId,
					audit: input.audit,
				})
			}),
		)
		yield* recordJoined(input, {
			kind: 'team',
			teamId: target.teamId,
			joinedOrg: !role,
		})
		return success(false)
	},
)

const redeemResourceLink = Effect.fn(
	'orgs/invite-link-redeem.redeemResourceLink',
)(function* (
	input: RedeemInput<Extract<InviteLinkTarget, { kind: 'resource' }>>,
): Effect.fn.Return<RedeemInviteLinkResult, unknown> {
	const { db, link, target, user } = input
	const success = (alreadyMember: boolean): RedeemInviteLinkResult => ({
		ok: true,
		alreadyMember,
		role: null,
		target,
		orgId: link.orgId,
	})
	const role = yield* liveMembershipRole(db, link.orgId, user.userId)
	if (role === 'owner' || role === 'admin') return success(true)
	if (!(yield* plannedResourceGrant(db, link.orgId, target, user.userId))) {
		return success(true)
	}
	const claimBlock = yield* claimSingleUse(input)
	if (claimBlock) return claimBlock
	// Plan again after the claim so a grant change that landed meanwhile is
	// merged rather than overwritten by a stale snapshot.
	const planned = yield* plannedResourceGrant(
		db,
		link.orgId,
		target,
		user.userId,
	)
	if (!planned) {
		yield* releaseClaim(input)
		return success(true)
	}
	yield* withClaimReleasedOnFailure(input, () =>
		upsertGrant({
			db,
			orgId: link.orgId,
			resourceType: target.resourceType,
			resourceId: target.resourceId,
			family: 'package',
			subject: { type: 'user', id: user.userId },
			preset: planned.preset,
			permissions: planned.permissions,
			createdByUserId: link.createdByUserId,
			audit: input.audit,
		}),
	)
	yield* recordJoined(input, {
		kind: 'resource',
		resourceType: target.resourceType,
		resourceId: target.resourceId,
		preset: target.preset,
		outsideCollaborator: role == null,
	})
	return success(false)
})
