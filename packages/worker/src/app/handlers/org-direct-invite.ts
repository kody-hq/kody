import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { addressedInviteLabel } from '#app/account-organizations-data.ts'
import { maskEmailAddressForNotice } from '#app/email/messages.ts'
import { inviteMatchesUser } from '#mcp/capabilities/access/invites.ts'
import { hashInviteToken } from '#mcp/capabilities/access/shared.ts'
import type { OrgDirectInviteLoaderData } from '#universal/loader-data.ts'
import { workspaceStartPath } from '#universal/org-pages.ts'
import {
	getInviteByTokenHash,
	type StoredInvite,
} from '#worker/orgs/access-writes.ts'
import { buildOrgAvatarUrl } from '#worker/orgs/org-avatar.ts'
import { getLiveOrgMembership } from '#worker/orgs/org-members-list.ts'
import { listTeams } from '#worker/orgs/org-teams-list.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

type Failure = Extract<OrgDirectInviteLoaderData, { ok: false }>

const failureMessages: Record<Failure['reason'], string> = {
	missing: 'Invite token is required.',
	invalid: 'This invite link is not valid.',
	accepted: 'This invite was already accepted.',
	revoked: 'This invite was revoked or declined.',
	expired: 'This invite has expired. Ask for a new one.',
	org_inactive: 'The organization for this invite is no longer active.',
}

function failure(reason: Failure['reason']): OrgDirectInviteLoaderData {
	return { ok: false, reason, error: failureMessages[reason] }
}

function blockedReason(invite: StoredInvite): Failure['reason'] | null {
	switch (invite.status) {
		case 'accepted':
			return 'accepted'
		case 'revoked':
			return 'revoked'
		case 'expired':
			return 'expired'
		case 'pending':
			return Date.parse(invite.expiresAt) <= Date.now() ? 'expired' : null
		default: {
			const exhaustive: never = invite.status
			throw new Error(`Unknown invite status: ${String(exhaustive)}`)
		}
	}
}

/**
 * Who the invite names, as the page shows it. Only the invitee should hold
 * the link, but an email is masked so a forwarded link does not reveal the
 * whole address.
 */
function addressedToLabel(invite: StoredInvite) {
	const parts: Array<string> = []
	if (invite.inviteeUsername) parts.push(`@${invite.inviteeUsername}`)
	if (invite.inviteeEmail) {
		parts.push(maskEmailAddressForNotice(invite.inviteeEmail))
	}
	return parts.join(' with ') || 'a specific account'
}

async function readPackageName(db: D1Database, invite: StoredInvite) {
	if (invite.resourceType !== 'package' || !invite.resourceId) return null
	const row = await db
		.prepare(
			`SELECT name FROM saved_packages
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(invite.resourceId, invite.orgId)
		.first<{ name: string }>()
	return row?.name ?? null
}

async function readInviterLabel(db: D1Database, userId: string) {
	const row = await db
		.prepare(
			`SELECT username, display_name FROM users
			 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(userId)
		.first<{ username: string | null; display_name: string | null }>()
	if (row?.display_name?.trim()) return row.display_name.trim()
	return row?.username ? `@${row.username}` : null
}

/**
 * The browser page for one direct invite (`inviteCreate`). Viewing it never
 * changes the invite. It tells a signed-in viewer whether this account can
 * accept, so someone signed in as the wrong account learns which one to use.
 * Accept and decline go through the same invite-id actions as Waiting.
 */
export async function loadDirectInvitePageData(input: {
	env: Env
	request: Request
	token: string
}): Promise<OrgDirectInviteLoaderData> {
	const db = input.env.APP_DB
	const token = input.token.trim()
	if (!token) return failure('missing')
	const invite = await getInviteByTokenHash(db, await hashInviteToken(token))
	if (!invite) return failure('invalid')
	const blocked = blockedReason(invite)
	if (blocked) return failure(blocked)
	const org = await getOrgById(db, invite.orgId)
	if (!org) return failure('org_inactive')
	const user = await readAuthenticatedAppUser(input.request, input.env)
	const label = addressedInviteLabel({
		kind: invite.kind,
		role: invite.role,
		resourceType: invite.resourceType,
		preset: invite.preset,
		packageName: await readPackageName(db, invite),
	})
	let viewer: Extract<OrgDirectInviteLoaderData, { ok: true }>['viewer'] = null
	if (user) {
		const matches = inviteMatchesUser(invite, {
			email: user.email,
			username: user.username,
		})
		const alreadyMember =
			matches &&
			invite.kind === 'membership' &&
			Boolean(await getLiveOrgMembership(db, invite.orgId, user.mcpUser.userId))
		viewer = {
			label: user.username ? `@${user.username}` : user.email,
			state: !matches
				? 'wrong_account'
				: invite.inviteeEmail && !user.emailVerified
					? 'verify_email'
					: alreadyMember
						? 'already_member'
						: 'can_accept',
		}
	}
	return {
		ok: true,
		token,
		inviteId: invite.id,
		org: {
			slug: org.slug,
			displayName: org.display_name,
			avatarUrl: buildOrgAvatarUrl({
				slug: org.slug,
				avatarKey: org.avatar_key,
			}),
			homeHref:
				invite.kind === 'membership'
					? workspaceStartPath(org.slug)
					: `/@${org.slug}`,
		},
		kind: invite.kind,
		label,
		teamNames:
			invite.teamIds.length > 0
				? (await listTeams(db, invite.orgId, invite.teamIds)).map(
						(team) => team.name,
					)
				: [],
		invitedBy: await readInviterLabel(db, invite.invitedByUserId),
		addressedTo: addressedToLabel(invite),
		expiresAt: invite.expiresAt,
		viewer,
	}
}
