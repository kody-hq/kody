import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { endMemberExecutionContextLeases } from '#worker/execution-contexts/service.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	orgHasPermission,
	resolveOrgManagementAccess,
	type ManagedOrg,
} from '#app/org-management-access.ts'
import type {
	OrgMemberView,
	OrgTeamMemberView,
	OrgTeamView,
	OrgTeamsLoaderData,
	ScopedInviteLinkView,
} from '#universal/loader-data.ts'
import { orgRoleLabel } from '#universal/org-pages.ts'
import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import {
	getUsernameFormatValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import {
	addTeamMember,
	createTeam,
	removeTeamMember,
} from '#worker/orgs/access-writes.ts'
import {
	listActiveOrgInviteLinks,
	proveInviteLinkEffects,
	type ListedInviteLink,
} from '#worker/orgs/invite-links.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { proveMembershipEffects } from '#worker/orgs/access-delegation.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { listOrgMembers } from '#worker/orgs/org-members-list.ts'
import { listTeamsWithMembers } from '#worker/orgs/org-teams-list.ts'

function toTeamMemberView(member: {
	userId: string
	username: string | null
	displayName: string | null
	avatarKey: string | null
}): OrgTeamMemberView {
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
	}
}

function toOrgMemberView(member: {
	userId: string
	username: string | null
	displayName: string | null
	avatarKey: string | null
	role: OrgRole
}): OrgMemberView {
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

function toTeamInviteLinkView(
	link: ListedInviteLink,
	teamNames: ReadonlyMap<string, string>,
): Array<ScopedInviteLinkView> {
	if (link.target.kind !== 'team') return []
	const teamName = teamNames.get(link.target.teamId)
	if (!teamName) return []
	return [
		{
			id: link.id,
			label: teamName,
			teamId: link.target.teamId,
			maxUses: link.maxUses,
			useCount: link.useCount,
			expiresAt: link.expiresAt,
			createdByUsername: link.createdByUsername,
			createdByDisplayName: link.createdByDisplayName,
		},
	]
}

export async function loadOrgTeamsData(input: {
	env: Env
	user: Parameters<typeof orgHasPermission>[1]
	org: ManagedOrg
	includeMemberOptions?: boolean
	includeInviteLinks?: boolean
}): Promise<OrgTeamsLoaderData> {
	const canManage =
		!input.org.personal &&
		(await orgHasPermission(input.env, input.user, 'team:write'))
	const canRemoveMembers = canManage
	// A team link also adds the person to the org, so it needs both.
	const canCreateInviteLinks =
		canManage && (await orgHasPermission(input.env, input.user, 'member:write'))
	const [teams, orgMembers, inviteLinks] = await Promise.all([
		listTeamsWithMembers(input.env.APP_DB, input.org.id),
		canManage && input.includeMemberOptions !== false
			? listOrgMembers(input.env.APP_DB, input.org.id)
			: Promise.resolve([]),
		canCreateInviteLinks && input.includeInviteLinks !== false
			? listActiveOrgInviteLinks(
					input.env.APP_DB,
					input.org.id,
					new Date().toISOString(),
					{ kind: 'team' },
				)
			: Promise.resolve([]),
	])
	const teamNames = new Map(teams.map((team) => [team.id, team.name]))
	const actor = { env: input.env, request: input.user.request }
	async function eligibleTeams(prove: (id: string) => Promise<unknown>) {
		const ids = await Promise.all(
			teams.map(async ({ id }) => {
				try {
					await prove(id)
					return id
				} catch (error) {
					if (error instanceof McpCallerError) return null
					throw error
				}
			}),
		)
		return ids.filter((id) => id !== null)
	}
	const [addMemberTeamIds, createInviteLinkTeamIds] = await Promise.all([
		canManage
			? eligibleTeams((id) =>
					proveMembershipEffects({
						actor,
						teamIds: [id],
						operation: ['team:write'],
					}),
				)
			: [],
		canCreateInviteLinks
			? eligibleTeams((id) =>
					proveInviteLinkEffects(actor, { kind: 'team', teamId: id }, []),
				)
			: [],
	])
	return {
		ok: true,
		org: input.org,
		teams: teams.map((team): OrgTeamView => ({
			id: team.id,
			slug: team.slug,
			name: team.name,
			description: team.description,
			memberCount: team.memberCount,
			members: team.members.map(toTeamMemberView),
		})),
		orgMembers: orgMembers.map(toOrgMemberView),
		canManage,
		canRemoveMembers,
		canCreateInviteLinks,
		addMemberTeamIds,
		createInviteLinkTeamIds,
		inviteLinks: inviteLinks.flatMap((link) =>
			toTeamInviteLinkView(link, teamNames),
		),
	}
}

export function personalOrgTeamWriteResponse() {
	return operationResult(
		{
			ok: false,
			error:
				'Teams belong to team organizations. Create a team organization to group people.',
		},
		400,
	)
}

export async function createOrganizationTeam({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	slug?: unknown
	name?: unknown
	description?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'team:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgTeamWriteResponse()

	const slugRaw = typeof fields.slug === 'string' ? fields.slug : ''
	const nameRaw = typeof fields.name === 'string' ? fields.name : ''
	const description =
		typeof fields.description === 'string' ? fields.description : undefined
	const slug = normalizeUsername(slugRaw)
	const formatError = getUsernameFormatValidationError(slug)
	if (formatError) {
		return operationResult({ ok: false, error: formatError }, 400)
	}
	const name = nameRaw.trim() || slug
	if (!name) {
		return operationResult(
			{ ok: false, error: 'A team name is required.' },
			400,
		)
	}
	try {
		await createTeam({
			db: env.APP_DB,
			orgId: access.org.id,
			slug,
			name,
			description,
			createdByUserId: user.mcpUser.userId,
			audit: orgAuditWriterFromRequest(env, user.request),
		})
	} catch (error) {
		reportHandledError('create-organization-team', error)
		const message =
			error instanceof Error ? error.message : 'Unable to create that team.'
		const conflict =
			/UNIQUE|unique|already exists/i.test(message) ||
			message.includes('constraint')
		return operationResult(
			{
				ok: false,
				error: conflict ? 'A team with that handle already exists.' : message,
			},
			conflict ? 409 : 400,
		)
	}
	return operationResult({ ok: true as const })
}
export async function addOrganizationTeamMember({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	teamId?: unknown
	userId?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'team:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgTeamWriteResponse()

	const teamId = typeof fields.teamId === 'string' ? fields.teamId.trim() : ''
	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	if (!teamId || !userId) {
		return operationResult(
			{ ok: false, error: 'A team and member are required.' },
			400,
		)
	}
	try {
		await addTeamMember({
			db: env.APP_DB,
			orgId: access.org.id,
			teamId,
			userId,
			addedByUserId: user.mcpUser.userId,
			actor: { env, request: user.request },
			audit: orgAuditWriterFromRequest(env, user.request),
		})
	} catch (error) {
		reportHandledError('add-organization-team-member', error)
		const message =
			error instanceof Error
				? error.message
				: 'Unable to add that person to the team.'
		return operationResult({ ok: false, error: message }, 400)
	}
	return operationResult({ ok: true as const })
}
export async function removeOrganizationTeamMember({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	teamId?: unknown
	userId?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'team:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) return personalOrgTeamWriteResponse()

	const teamId = typeof fields.teamId === 'string' ? fields.teamId.trim() : ''
	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	if (!teamId || !userId) {
		return operationResult(
			{ ok: false, error: 'A team and member are required.' },
			400,
		)
	}
	try {
		await removeTeamMember({
			db: env.APP_DB,
			orgId: access.org.id,
			teamId,
			userId,
			audit: orgAuditWriterFromRequest(env, user.request),
		})
		await endMemberExecutionContextLeases(env, {
			orgId: access.org.id,
			userId,
		})
	} catch (error) {
		reportHandledError('remove-organization-team-member', error)
		const message =
			error instanceof Error
				? error.message
				: 'Unable to remove that person from the team.'
		return operationResult({ ok: false, error: message }, 400)
	}
	return operationResult({ ok: true as const })
}
