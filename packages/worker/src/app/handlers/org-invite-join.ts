import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	readAuthenticatedAppUser,
	type AuthenticatedAppUser,
} from '#app/authenticated-user.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import {
	checkRateLimit,
	orgInviteJoinRateLimitConfig,
	releaseRateLimit,
} from '#app/rate-limit.ts'
import { operationResult } from '#app/operation-result.ts'
import { buildOrgAvatarUrl } from '#worker/orgs/org-avatar.ts'
import {
	clearInviteLinkPending,
	getPendingInviteLinkForPerson,
	recordInviteLinkPending,
} from '#worker/orgs/invite-link-pending.ts'
import {
	hasRedeemedInviteLink,
	inviteLinkAlreadySatisfied,
	inviteLinkCreatorStillValid,
	inviteLinkTargetBlock,
	type InviteLinkTargetBlockReason,
	redeemOrgInviteLink,
} from '#worker/orgs/invite-link-redeem.ts'
import {
	getInviteLinkByTokenHash,
	hashInviteLinkToken,
	inviteLinkBlockMessage,
	type InviteLinkRedeemBlockReason,
	type InviteLinkTarget,
	type StoredInviteLink,
} from '#worker/orgs/invite-links.ts'
import { getLiveOrgMembership } from '#worker/orgs/org-members-list.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type {
	OrgInviteJoinLoaderData,
	OrgInviteJoinOffer,
} from '#universal/loader-data.ts'
import { orgOverviewPath, orgRoleLabel } from '#universal/org-pages.ts'
import {
	packageCollaboratorPresetDescription,
	packageCollaboratorPresetLabel,
} from '#universal/package-collaborators.ts'
import { routes } from '#universal/routes.ts'

function joinRateLimitKey(request: Request, key: string) {
	const ip = getRequestIp(request) ?? 'unknown'
	const keyPrefix = key.slice(0, 8) || 'missing'
	return `org-invite-join:${ip}:${keyPrefix}`
}

const readTeamName = Effect.fn('org-invite-join.readTeamName')(function* (
	db: D1Database,
	orgId: string,
	teamId: string,
) {
	const row = yield* d1('org-invite-join.readTeamName.first', () =>
		db
			.prepare(
				`SELECT name FROM teams
			 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
			)
			.bind(teamId, orgId)
			.first<{ name: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.name ?? null
})

const readPackageNames = Effect.fn('org-invite-join.readPackageNames')(
	function* (db: D1Database, orgId: string, packageId: string) {
		return yield* d1('org-invite-join.readPackageNames.first', () =>
			db
				.prepare(
					`SELECT name, kody_id FROM saved_packages
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(packageId, orgId)
				.first<{ name: string; kody_id: string }>(),
		).pipe(Effect.mapError(outboundCause))
	},
)

const readCreatorLabel = Effect.fn('org-invite-join.readCreatorLabel')(
	function* (db: D1Database, userId: string) {
		const row = yield* d1('org-invite-join.readCreatorLabel.first', () =>
			db
				.prepare(
					`SELECT username, display_name FROM users
			 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(userId)
				.first<{ username: string | null; display_name: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		if (row?.display_name?.trim()) return row.display_name.trim()
		return row?.username ? `@${row.username}` : null
	},
)

const buildOffer = Effect.fn('org-invite-join.buildOffer')(function* (input: {
	db: D1Database
	link: StoredInviteLink
	orgSlug: string
	isMember: boolean
}): Effect.fn.Return<OrgInviteJoinOffer | null, unknown> {
	const target = input.link.target
	switch (target.kind) {
		case 'membership': {
			const teamNames: Array<string> = []
			for (const teamId of input.link.teamIds) {
				const teamName = yield* readTeamName(input.db, input.link.orgId, teamId)
				if (teamName) teamNames.push(teamName)
			}
			return {
				kind: 'membership' as const,
				role: target.role,
				roleLabel: orgRoleLabel(target.role),
				teamNames,
			}
		}
		case 'team': {
			const teamName = yield* readTeamName(
				input.db,
				input.link.orgId,
				target.teamId,
			)
			if (!teamName) return null
			return { kind: 'team' as const, teamName, joinsOrg: !input.isMember }
		}
		case 'resource': {
			const pkg = yield* readPackageNames(
				input.db,
				input.link.orgId,
				target.resourceId,
			)
			if (!pkg) return null
			return {
				kind: 'resource' as const,
				packageName: pkg.name,
				packageHref: routes.communityPackage.href({
					username: input.orgSlug,
					kodyId: pkg.kody_id,
				}),
				preset: target.preset,
				presetLabel: packageCollaboratorPresetLabel(target.preset),
				presetDescription: packageCollaboratorPresetDescription(target.preset),
				outsideCollaborator: !input.isMember,
			}
		}
		default: {
			const exhaustive: never = target
			return yield* Effect.fail(
				new Error(`Unknown invite link target: ${String(exhaustive)}`),
			)
		}
	}
})

function failure(
	reason: Extract<OrgInviteJoinLoaderData, { ok: false }>['reason'],
	error?: string,
): OrgInviteJoinLoaderData {
	return {
		ok: false,
		reason,
		error:
			error ??
			(reason === 'missing'
				? 'Invite link token is required.'
				: inviteLinkBlockMessage(reason)),
	}
}

/**
 * A team or package link that stopped working can still be settled for the
 * viewer: they already hold what it gives (show that), or they spent it
 * themselves (say so instead of a generic "used up"). Membership links keep
 * reporting the block itself.
 */
const settledBlockedLinkForViewer = Effect.fn(
	'org-invite-join.settledBlockedLinkForViewer',
)(function* (
	db: D1Database,
	link: StoredInviteLink,
	block: InviteLinkTargetBlockReason,
	viewerId: string,
): Effect.fn.Return<'satisfied' | 'already_used' | null, unknown> {
	if (link.target.kind === 'membership') return null
	if (block !== 'exhausted' && block !== 'expired' && block !== 'revoked') {
		return null
	}
	if (
		yield* legacy(
			'org-invite-join.settledBlockedLinkForViewer.inviteLinkAlreadySatisfied',
			() => inviteLinkAlreadySatisfied(db, link, viewerId),
		)
	)
		return 'satisfied'
	if (
		yield* legacy(
			'org-invite-join.settledBlockedLinkForViewer.hasRedeemedInviteLink',
			() => hasRedeemedInviteLink(db, link.id, viewerId),
		)
	)
		return 'already_used'
	return null
})

/**
 * The accept page for one link. Viewing it never applies the link; a
 * signed-in viewer who still needs what it gives gets a pending row so the
 * invite also waits on their Organizations page.
 */
export const loadJoinPageData = Effect.fn('org-invite-join.loadJoinPageData')(
	function* (input: {
		env: Env
		request: Request
		token: string
	}): Effect.fn.Return<OrgInviteJoinLoaderData, unknown> {
		const db = input.env.APP_DB
		const token = input.token.trim()
		if (!token) return failure('missing')
		const tokenHash = yield* legacy(
			'org-invite-join.loadJoinPageData.hashInviteLinkToken',
			() => hashInviteLinkToken(token),
		)
		const link = yield* legacy(
			'org-invite-join.loadJoinPageData.getInviteLinkByTokenHash',
			() => getInviteLinkByTokenHash(db, tokenHash),
		)
		if (!link) return failure('invalid')
		const user = yield* legacy(
			'org-invite-join.loadJoinPageData.readAuthenticatedAppUser',
			() => readAuthenticatedAppUser(input.request, input.env),
		)
		const viewerId = user?.mcpUser.userId ?? null
		const block = yield* legacy(
			'org-invite-join.loadJoinPageData.inviteLinkTargetBlock',
			() => inviteLinkTargetBlock(db, link),
		)
		if (block) {
			const settled = viewerId
				? yield* settledBlockedLinkForViewer(db, link, block, viewerId)
				: null
			if (settled !== 'satisfied') return failure(settled ?? block)
		}
		if (
			link.target.kind !== 'membership' &&
			!(yield* legacy(
				'org-invite-join.loadJoinPageData.inviteLinkCreatorStillValid',
				() => inviteLinkCreatorStillValid(db, link),
			)) &&
			!(
				viewerId &&
				(yield* legacy(
					'org-invite-join.loadJoinPageData.inviteLinkAlreadySatisfied',
					() => inviteLinkAlreadySatisfied(db, link, viewerId),
				))
			)
		) {
			if (viewerId) {
				yield* legacy(
					'org-invite-join.loadJoinPageData.clearInviteLinkPending',
					() =>
						clearInviteLinkPending({ db, linkId: link.id, userId: viewerId }),
				)
			}
			return failure('inviter_gone')
		}
		const org = yield* legacy(
			'org-invite-join.loadJoinPageData.getOrgById',
			() => getOrgById(db, link.orgId),
		)
		if (!org) return failure('invalid')
		const isMember = viewerId
			? Boolean(
					yield* legacy(
						'org-invite-join.loadJoinPageData.getLiveOrgMembership',
						() => getLiveOrgMembership(db, link.orgId, viewerId),
					),
				)
			: false
		const offer = yield* buildOffer({ db, link, orgSlug: org.slug, isMember })
		if (!offer) return failure('target_gone')
		const alreadyMember = viewerId
			? yield* legacy(
					'org-invite-join.loadJoinPageData.inviteLinkAlreadySatisfied',
					() => inviteLinkAlreadySatisfied(db, link, viewerId),
				)
			: false
		if (viewerId) {
			if (alreadyMember) {
				yield* legacy(
					'org-invite-join.loadJoinPageData.clearInviteLinkPending',
					() =>
						clearInviteLinkPending({ db, linkId: link.id, userId: viewerId }),
				)
			} else if (
				link.target.kind !== 'membership' &&
				(yield* legacy(
					'org-invite-join.loadJoinPageData.hasRedeemedInviteLink',
					() => hasRedeemedInviteLink(db, link.id, viewerId),
				))
			) {
				yield* legacy(
					'org-invite-join.loadJoinPageData.clearInviteLinkPending',
					() =>
						clearInviteLinkPending({ db, linkId: link.id, userId: viewerId }),
				)
				return failure('already_used')
			} else {
				yield* legacy(
					'org-invite-join.loadJoinPageData.recordInviteLinkPending',
					() =>
						recordInviteLinkPending({ db, linkId: link.id, userId: viewerId }),
				)
			}
		}
		return {
			ok: true as const,
			token,
			org: {
				slug: org.slug,
				displayName: org.display_name,
				avatarUrl: buildOrgAvatarUrl({
					slug: org.slug,
					avatarKey: org.avatar_key,
				}),
				personal: yield* legacy(
					'org-invite-join.loadJoinPageData.isPersonalOrg',
					() => isPersonalOrg(db, link.orgId),
				),
			},
			offer,
			invitedBy: yield* readCreatorLabel(db, link.createdByUserId),
			expiresAt: link.expiresAt,
			alreadyMember,
			authenticated: Boolean(user),
		}
	},
)

const redirectAfterAccept = Effect.fn('org-invite-join.redirectAfterAccept')(
	function* (db: D1Database, orgId: string, target: InviteLinkTarget) {
		const org = yield* legacy(
			'org-invite-join.redirectAfterAccept.getOrgById',
			() => getOrgById(db, orgId),
		)
		const slug = org?.slug
		if (!slug) return { orgSlug: null, redirectTo: '/' }
		switch (target.kind) {
			case 'membership':
				return { orgSlug: slug, redirectTo: orgOverviewPath(slug) }
			case 'team':
				return {
					orgSlug: slug,
					redirectTo: routes.orgTeams.href({ orgSlug: slug }),
				}
			case 'resource': {
				const pkg = yield* readPackageNames(db, orgId, target.resourceId)
				return {
					orgSlug: slug,
					redirectTo: pkg
						? routes.communityPackage.href({
								username: slug,
								kodyId: pkg.kody_id,
							})
						: `/@${slug}`,
				}
			}
			default: {
				const exhaustive: never = target
				return yield* Effect.fail(
					new Error(`Unknown invite link target: ${String(exhaustive)}`),
				)
			}
		}
	},
)

/** Blocks the person cannot fix by trying again, so the pending row goes. */
const terminalBlocks = new Set<InviteLinkRedeemBlockReason>([
	'invalid',
	'revoked',
	'expired',
	'exhausted',
	'org_inactive',
	'personal_org',
	'inviter_gone',
	'target_gone',
	'already_used',
])

/** Shared by the `/join/:token` accept and the Organizations page accept. */
const acceptInviteLink = Effect.fn('org-invite-join.acceptInviteLink')(
	function* (input: {
		env: Env
		request: Request
		user: AuthenticatedAppUser
		link: StoredInviteLink
		rateKey: string
	}) {
		const { env, user, link } = input
		const db = env.APP_DB
		const userId = user.mcpUser.userId
		const result = yield* legacy(
			'org-invite-join.acceptInviteLink.redeemOrgInviteLink',
			() =>
				redeemOrgInviteLink({
					db,
					env,
					link,
					user: {
						userId,
						email: user.email,
						emailVerified: user.emailVerified,
					},
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
		if (!result.ok) {
			if (result.reason === 'domain' || result.reason === 'unverified_email') {
				yield* legacy('org-invite-join.acceptInviteLink.releaseRateLimit', () =>
					releaseRateLimit(db, input.rateKey),
				)
			}
			if (terminalBlocks.has(result.reason)) {
				yield* legacy(
					'org-invite-join.acceptInviteLink.clearInviteLinkPending',
					() => clearInviteLinkPending({ db, linkId: link.id, userId }),
				)
			}
			return operationResult(
				{ ok: false as const, error: result.error, reason: result.reason },
				400,
			)
		}
		yield* legacy(
			'org-invite-join.acceptInviteLink.clearInviteLinkPending',
			() => clearInviteLinkPending({ db, linkId: link.id, userId }),
		)
		const destination = yield* redirectAfterAccept(
			db,
			result.orgId,
			result.target,
		)
		return operationResult({
			ok: true as const,
			alreadyMember: result.alreadyMember,
			kind: result.target.kind,
			role: result.role,
			...destination,
		})
	},
)

const rateLimited = Effect.fn('org-invite-join.rateLimited')(function* (
	request: Request,
	env: Env,
	key: string,
) {
	const rateKey = joinRateLimitKey(request, key)
	const limited = yield* legacy(
		'org-invite-join.rateLimited.checkRateLimit',
		() => checkRateLimit(env.APP_DB, rateKey, orgInviteJoinRateLimitConfig),
	)
	return { rateKey, allowed: limited.allowed }
})

function tooManyAttempts() {
	return operationResult(
		{ ok: false, error: 'Too many join attempts. Try again shortly.' },
		429,
	)
}

function invalidLinkResponse() {
	return operationResult(
		{
			ok: false,
			error: inviteLinkBlockMessage('invalid'),
			reason: 'invalid' satisfies InviteLinkRedeemBlockReason,
		},
		400,
	)
}

export const joinWebsiteOrganization = Effect.fn(
	'org-invite-join.joinWebsiteOrganization',
)(function* ({
	env,
	request,
	user,
	token,
}: InviteOperationContext & { token: string }) {
	const limit = yield* rateLimited(request, env, token)
	if (!limit.allowed) return tooManyAttempts()
	const tokenHash = yield* legacy(
		'org-invite-join.joinWebsiteOrganization.hashInviteLinkToken',
		() => hashInviteLinkToken(token.trim()),
	)
	const link = yield* legacy(
		'org-invite-join.joinWebsiteOrganization.getInviteLinkByTokenHash',
		() => getInviteLinkByTokenHash(env.APP_DB, tokenHash),
	)
	if (!link) return invalidLinkResponse()
	return yield* acceptInviteLink({
		env,
		request,
		user,
		link,
		rateKey: limit.rateKey,
	})
})

export const declineWebsiteOrganizationInvite = Effect.fn(
	'org-invite-join.declineWebsiteOrganizationInvite',
)(function* ({ env, user, token }: InviteOperationContext & { token: string }) {
	const tokenHash = yield* legacy(
		'org-invite-join.declineWebsiteOrganizationInvite.hashInviteLinkToken',
		() => hashInviteLinkToken(token.trim()),
	)
	const link = yield* legacy(
		'org-invite-join.declineWebsiteOrganizationInvite.getInviteLinkByTokenHash',
		() => getInviteLinkByTokenHash(env.APP_DB, tokenHash),
	)
	if (!link) return invalidLinkResponse()
	yield* legacy(
		'org-invite-join.declineWebsiteOrganizationInvite.clearInviteLinkPending',
		() =>
			clearInviteLinkPending({
				db: env.APP_DB,
				linkId: link.id,
				userId: user.mcpUser.userId,
			}),
	)
	return operationResult({
		ok: true as const,
		redirectTo: `${routes.accountOrganizations.href()}#invites`,
	})
})

/**
 * Accept from the Organizations page. The pending row proves this person
 * opened the link, so the token is not needed again.
 */
export const acceptWebsiteInviteLink = Effect.fn(
	'org-invite-join.acceptWebsiteInviteLink',
)(function* ({
	env,
	request,
	user,
	linkId,
}: InviteOperationContext & { linkId: string }) {
	const limit = yield* rateLimited(request, env, linkId)
	if (!limit.allowed) return tooManyAttempts()
	const link = linkId
		? yield* legacy(
				'org-invite-join.acceptWebsiteInviteLink.getPendingInviteLinkForPerson',
				() =>
					getPendingInviteLinkForPerson({
						db: env.APP_DB,
						linkId,
						userId: user.mcpUser.userId,
					}),
			)
		: null
	if (!link) return invalidLinkResponse()
	return yield* acceptInviteLink({
		env,
		request,
		user,
		link,
		rateKey: limit.rateKey,
	})
})

export const declineWebsiteInviteLink = Effect.fn(
	'org-invite-join.declineWebsiteInviteLink',
)(function* ({
	env,
	user,
	linkId,
}: InviteOperationContext & { linkId: string }) {
	const cleared = linkId
		? yield* legacy(
				'org-invite-join.declineWebsiteInviteLink.clearInviteLinkPending',
				() =>
					clearInviteLinkPending({
						db: env.APP_DB,
						linkId,
						userId: user.mcpUser.userId,
					}),
			)
		: false
	if (!cleared) return invalidLinkResponse()
	return operationResult({ ok: true as const })
})

type InviteOperationContext = {
	env: Env
	request: Request
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
