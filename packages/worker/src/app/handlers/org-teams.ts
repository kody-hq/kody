import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
	type ListedInviteLink,
} from '#worker/orgs/invite-links.ts'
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
	role: 'owner' | 'admin' | 'member' | 'billing'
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

export const loadOrgTeamsData = Effect.fn('org-teams.loadOrgTeamsData')(
	function* (input: {
		env: Env
		user: Parameters<typeof orgHasPermission>[1]
		org: ManagedOrg
	}): Effect.fn.Return<OrgTeamsLoaderData, unknown> {
		const canManage =
			!input.org.personal &&
			(yield* legacy('org-teams.loadOrgTeamsData.orgHasPermission', () =>
				orgHasPermission(input.env, input.user, 'team:write'),
			))
		const canRemoveMembers = canManage
		// A team link also adds the person to the org, so it needs both.
		const canCreateInviteLinks =
			canManage &&
			(yield* legacy('org-teams.loadOrgTeamsData.orgHasPermission', () =>
				orgHasPermission(input.env, input.user, 'member:write'),
			))
		const [teams, orgMembers, inviteLinks] = yield* Effect.all(
			[
				legacy('org-teams.loadOrgTeamsData.listTeamsWithMembers', () =>
					listTeamsWithMembers(input.env.APP_DB, input.org.id),
				),
				canManage
					? legacy('org-teams.loadOrgTeamsData.listOrgMembers', () =>
							listOrgMembers(input.env.APP_DB, input.org.id),
						)
					: Effect.succeed([]),
				canCreateInviteLinks
					? Effect.gen(function* () {
							const argument1 = new Date(yield* Clock.currentTimeMillis)
							return yield* legacy(
								'org-teams.loadOrgTeamsData.listActiveOrgInviteLinks',
								() =>
									listActiveOrgInviteLinks(
										input.env.APP_DB,
										input.org.id,
										argument1.toISOString(),
										{ kind: 'team' },
									),
							)
						})
					: Effect.succeed([]),
			],
			{ concurrency: 'unbounded' },
		)
		const teamNames = new Map(teams.map((team) => [team.id, team.name]))
		return {
			ok: true as const,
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
			inviteLinks: inviteLinks.flatMap((link) =>
				toTeamInviteLinkView(link, teamNames),
			),
		}
	},
)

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

export const createOrganizationTeam = Effect.fn(
	'org-teams.createOrganizationTeam',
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
	slug?: unknown
	name?: unknown
	description?: unknown
	orgSlug?: string
}) {
	const access = yield* legacy(
		'org-teams.createOrganizationTeam.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'team:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgTeamWriteResponse()

	const slugRaw = typeof fields.slug === 'string' ? fields.slug : ''
	const nameRaw = typeof fields.name === 'string' ? fields.name : ''
	const description =
		typeof fields.description === 'string' ? fields.description : undefined
	const slug = normalizeUsername(slugRaw)
	const formatError = getUsernameFormatValidationError(slug)
	if (formatError) {
		return operationResult({ ok: false as const, error: formatError }, 400)
	}
	const name = nameRaw.trim() || slug
	if (!name) {
		return operationResult(
			{ ok: false as const, error: 'A team name is required.' as const },
			400,
		)
	}
	const outcome1 = yield* Effect.gen(function* () {
		yield* legacy('org-teams.createOrganizationTeam.createTeam', () =>
			createTeam({
				db: env.APP_DB,
				orgId: access.org.id,
				slug,
				name,
				description,
				createdByUserId: user.mcpUser.userId,
				audit: orgAuditWriterFromRequest(env, user.request),
			}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error ? error.message : 'Unable to create that team.'
				const conflict =
					/UNIQUE|unique|already exists/i.test(message) ||
					message.includes('constraint')
				return {
					value: operationResult(
						{
							ok: false as const,
							error: conflict
								? 'A team with that handle already exists.'
								: message,
						},
						conflict ? 409 : 400,
					),
				}
			}),
		),
	)
	if (outcome1) return outcome1.value
	return operationResult({ ok: true as const })
})
export const addOrganizationTeamMember = Effect.fn(
	'org-teams.addOrganizationTeamMember',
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
	teamId?: unknown
	userId?: unknown
	orgSlug?: string
}) {
	const access = yield* legacy(
		'org-teams.addOrganizationTeamMember.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'team:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgTeamWriteResponse()

	const teamId = typeof fields.teamId === 'string' ? fields.teamId.trim() : ''
	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	if (!teamId || !userId) {
		return operationResult(
			{ ok: false as const, error: 'A team and member are required.' as const },
			400,
		)
	}
	const outcome2 = yield* Effect.gen(function* () {
		yield* legacy('org-teams.addOrganizationTeamMember.addTeamMember', () =>
			addTeamMember({
				db: env.APP_DB,
				orgId: access.org.id,
				teamId,
				userId,
				addedByUserId: user.mcpUser.userId,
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
						: 'Unable to add that person to the team.'
				return {
					value: operationResult({ ok: false as const, error: message }, 400),
				}
			}),
		),
	)
	if (outcome2) return outcome2.value
	return operationResult({ ok: true as const })
})
export const removeOrganizationTeamMember = Effect.fn(
	'org-teams.removeOrganizationTeamMember',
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
	teamId?: unknown
	userId?: unknown
	orgSlug?: string
}) {
	const access = yield* legacy(
		'org-teams.removeOrganizationTeamMember.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'team:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) return personalOrgTeamWriteResponse()

	const teamId = typeof fields.teamId === 'string' ? fields.teamId.trim() : ''
	const userId = typeof fields.userId === 'string' ? fields.userId.trim() : ''
	if (!teamId || !userId) {
		return operationResult(
			{ ok: false as const, error: 'A team and member are required.' as const },
			400,
		)
	}
	const outcome3 = yield* Effect.gen(function* () {
		yield* legacy(
			'org-teams.removeOrganizationTeamMember.removeTeamMember',
			() =>
				removeTeamMember({
					db: env.APP_DB,
					orgId: access.org.id,
					teamId,
					userId,
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
		yield* legacy(
			'org-teams.removeOrganizationTeamMember.endMemberExecutionContextLeases',
			() =>
				endMemberExecutionContextLeases(env, {
					orgId: access.org.id,
					userId,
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
						: 'Unable to remove that person from the team.'
				return {
					value: operationResult({ ok: false as const, error: message }, 400),
				}
			}),
		),
	)
	if (outcome3) return outcome3.value
	return operationResult({ ok: true as const })
})
