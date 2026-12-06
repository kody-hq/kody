import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import { listGrants } from '#worker/orgs/access-writes.ts'
import { listPackageProfileGrants } from '#worker/profiles/package-grants.ts'
import {
	grantPresets,
	permissionsForGrantPreset,
} from '@kody-internal/shared/grant-presets.ts'
import {
	countOrgMembers,
	listOrgMembers,
	type ListedOrgMember,
} from '#worker/orgs/org-members-list.ts'
import { listTeams, type ListedTeam } from '#worker/orgs/org-teams-list.ts'
import {
	isPackageCollaboratorPreset,
	type PackageCollaboratorInviteView,
	type PackageCollaboratorKind,
	type PackageCollaboratorOptions,
	type PackageCollaboratorView,
} from '#universal/package-collaborators.ts'

/** Collaborators and remaining add-options for one package or file. */
export type PackageCollaborators = {
	collaborators: Array<PackageCollaboratorView>
	options: PackageCollaboratorOptions
}

type UserRow = {
	user_id: string
	username: string | null
	display_name: string | null
	avatar_key: string | null
}

function readPresetFromPermissions(permissions: ReadonlyArray<string>) {
	const held = new Set(permissions)
	return (
		grantPresets.find((preset) => {
			const expected = permissionsForGrantPreset('package', preset)
			return (
				expected.length === held.size &&
				expected.every((permission) => held.has(permission))
			)
		}) ?? null
	)
}

function readPreset(value: string | null) {
	return value !== null && isPackageCollaboratorPreset(value) ? value : null
}

const kindOrder: Record<PackageCollaboratorKind, number> = {
	org: 0,
	team: 1,
	member: 2,
	outside: 3,
	profile: 4,
}

export const everyoneInOrgLabel = 'Everyone in this organization'

async function loadUsers(db: D1Database, userIds: ReadonlyArray<string>) {
	if (userIds.length === 0) return new Map<string, UserRow>()
	const rows = await db
		.prepare(
			`SELECT stable_user_id AS user_id, username, display_name, avatar_key
			 FROM users
			 WHERE deleted_at IS NULL
			   AND stable_user_id IN (${userIds.map(() => '?').join(', ')})`,
		)
		.bind(...userIds)
		.all<UserRow>()
	return new Map((rows.results ?? []).map((row) => [row.user_id, row]))
}

/** Pending, unexpired grant invites on one package. Callers authorize first. */
export async function listPendingPackageInvites(input: {
	db: D1Database
	orgId: string
	packageId: string
	now?: string
}): Promise<Array<PackageCollaboratorInviteView>> {
	const rows = await input.db
		.prepare(
			`SELECT id, preset, invitee_email, invitee_username, expires_at, created_at
			 FROM invites
			 WHERE org_id = ?
			   AND kind = 'grant'
			   AND resource_type = 'package'
			   AND resource_id = ?
			   AND status = 'pending'
			   AND expires_at > ?
			 ORDER BY created_at DESC, id ASC`,
		)
		.bind(input.orgId, input.packageId, input.now ?? new Date().toISOString())
		.all<{
			id: string
			preset: string | null
			invitee_email: string | null
			invitee_username: string | null
			expires_at: string
			created_at: string
		}>()
	return (rows.results ?? []).map((row) => ({
		id: row.id,
		inviteeEmail: row.invitee_email,
		inviteeUsername: row.invitee_username,
		preset: readPreset(row.preset),
		expiresAt: row.expires_at,
		createdAt: row.created_at,
	}))
}

/**
 * Everyone who holds a live grant on one package in its owning org (everyone
 * in the org, teams, members, and outside collaborators) and the subjects a
 * manager can still add. Callers authorize first.
 */
export async function listPackageCollaborators(input: {
	db: D1Database
	orgId: string
	packageId: string
}): Promise<PackageCollaborators> {
	return listResourceCollaborators({
		...input,
		resourceType: 'package',
		resourceId: input.packageId,
	})
}

/**
 * Shared subject projection for package and file access panels: everyone who
 * holds a live grant (org, teams, members, outside collaborators) and the
 * subjects a manager can still add. Profile grants appear only for packages.
 * Every member without a direct grant is an add option: no role holds a
 * resource implicitly. Callers authorize first.
 */
export async function listResourceCollaborators(input: {
	db: D1Database
	orgId: string
	resourceType: 'package' | 'file'
	resourceId: string
}): Promise<PackageCollaborators> {
	const { db, orgId, resourceType, resourceId } = input
	const [grants, members, teams, profileGrants] = await Promise.all([
		listGrants({ db, orgId, resourceType, resourceId }),
		listOrgMembers(db, orgId),
		listTeams(db, orgId),
		resourceType === 'package'
			? listPackageProfileGrants({ db, orgId, packageId: resourceId })
			: Promise.resolve([]),
	])
	const membersById = new Map(members.map((member) => [member.userId, member]))
	const users = await loadUsers(db, [
		...new Set(
			grants
				.filter(
					(grant) =>
						grant.subjectType === 'user' && !membersById.has(grant.subjectId),
				)
				.map((grant) => grant.subjectId),
		),
	])
	return {
		collaborators: projectCollaborators({
			orgId,
			grants,
			members,
			teams,
			profileGrants,
			users,
		}),
		options: collaboratorOptions(orgId, grants, members, teams),
	}
}

type ResourceGrants = Awaited<ReturnType<typeof listGrants>>

export async function listPackageCollaboratorRows(input: {
	db: D1Database
	orgId: string
	packageId: string
}) {
	const { db, orgId, packageId } = input
	const grantsRead = listGrants({
		db,
		orgId,
		resourceType: 'package',
		resourceId: packageId,
	})
	const subjectsRead = grantsRead.then(async (grants) => {
		const userIds = [
			...new Set(
				grants
					.filter((grant) => grant.subjectType === 'user')
					.map((grant) => grant.subjectId),
			),
		]
		const teamIds = grants
			.filter((grant) => grant.subjectType === 'team')
			.map((grant) => grant.subjectId)
		const everyone = grants.some(
			(grant) => grant.subjectType === 'org' && grant.subjectId === orgId,
		)
		const [members, teams, users, orgMemberCount] = await Promise.all([
			listOrgMembers(db, orgId, userIds),
			listTeams(db, orgId, teamIds),
			loadUsers(db, userIds),
			everyone ? countOrgMembers(db, orgId) : 0,
		])
		return { grants, members, teams, users, orgMemberCount }
	})
	const [subjects, profileGrants] = await Promise.all([
		subjectsRead,
		listPackageProfileGrants(input),
	])
	return projectCollaborators({ ...subjects, orgId, profileGrants })
}

export async function listPackageCollaboratorOptions(input: {
	db: D1Database
	orgId: string
	packageId: string
}) {
	const { db, orgId, packageId } = input
	const [grants, members, teams] = await Promise.all([
		listGrants({ db, orgId, resourceType: 'package', resourceId: packageId }),
		listOrgMembers(db, orgId),
		listTeams(db, orgId),
	])
	return collaboratorOptions(orgId, grants, members, teams)
}

function projectCollaborators(input: {
	orgMemberCount?: number
	users: Map<string, UserRow>
	orgId: string
	grants: ResourceGrants
	members: Array<ListedOrgMember>
	teams: Array<ListedTeam>
	profileGrants: Awaited<ReturnType<typeof listPackageProfileGrants>>
}) {
	const { users, orgId, grants, members, teams, profileGrants } = input
	const membersById = new Map(members.map((member) => [member.userId, member]))
	const teamsById = new Map(teams.map((team) => [team.id, team]))

	const collaborators = grants.flatMap(
		(grant): Array<PackageCollaboratorView> => {
			const base = {
				grantId: grant.id,
				subjectId: grant.subjectId,
				preset: readPreset(grant.preset),
				permissions: grant.permissions,
				createdAt: grant.createdAt,
				expiresAt: grant.expiresAt,
				allowUnmappableCredentialChanges:
					grant.allowUnmappableCredentialChanges,
			}
			if (grant.subjectType === 'org') {
				// The subject is only ever this org; anything else grants nobody.
				if (grant.subjectId !== orgId) return []
				return [
					{
						...base,
						subjectType: 'org',
						kind: 'org',
						label: everyoneInOrgLabel,
						username: null,
						displayName: null,
						avatarUrl: null,
						teamSlug: null,
						teamMemberCount: input.orgMemberCount ?? members.length,
					},
				]
			}
			if (grant.subjectType === 'team') {
				const team = teamsById.get(grant.subjectId)
				// A deleted team's leftover grant gives nobody access; leave it out.
				if (!team) return []
				return [
					{
						...base,
						subjectType: 'team',
						kind: 'team',
						label: team.name,
						username: null,
						displayName: null,
						avatarUrl: null,
						teamSlug: team.slug,
						teamMemberCount: team.memberCount,
					},
				]
			}
			const member = membersById.get(grant.subjectId)
			const outside = users.get(grant.subjectId)
			const username = member?.username ?? outside?.username ?? null
			const displayName = member?.displayName ?? outside?.display_name ?? null
			const avatarKey = member?.avatarKey ?? outside?.avatar_key ?? null
			return [
				{
					...base,
					subjectType: 'user',
					kind: member ? 'member' : 'outside',
					label: username
						? `@${username}`
						: displayName?.trim() || 'Deleted account',
					username,
					displayName,
					avatarUrl: username
						? buildUserAvatarUrl({
								username,
								avatarKey,
							})
						: null,
					teamSlug: null,
					teamMemberCount: null,
				},
			]
		},
	)
	for (const grant of profileGrants) {
		collaborators.push({
			grantId: grant.grantId,
			subjectType: 'profile',
			subjectId: grant.profileId,
			kind: 'profile',
			label: grant.active
				? `Profile ${grant.profileName}`
				: `Profile ${grant.profileName} (inactive)`,
			username: null,
			displayName: null,
			avatarUrl: null,
			teamSlug: null,
			teamMemberCount: null,
			profileName: grant.profileName,
			profileActive: grant.active,
			preset: readPresetFromPermissions(grant.permissions),
			permissions: grant.permissions,
			createdAt: grant.createdAt,
		})
	}
	collaborators.sort(
		(left, right) =>
			kindOrder[left.kind] - kindOrder[right.kind] ||
			left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }),
	)

	return collaborators
}

function collaboratorOptions(
	orgId: string,
	grants: ResourceGrants,
	members: Array<ListedOrgMember>,
	teams: Array<ListedTeam>,
): PackageCollaboratorOptions {
	const grantedTeams = new Set(
		grants.filter((g) => g.subjectType === 'team').map((g) => g.subjectId),
	)
	const grantedUsers = new Set(
		grants.filter((g) => g.subjectType === 'user').map((g) => g.subjectId),
	)
	const everyoneGranted = grants.some(
		(g) => g.subjectType === 'org' && g.subjectId === orgId,
	)
	return {
		everyone: everyoneGranted ? null : { orgId, memberCount: members.length },
		teams: teams
			.filter((team) => !grantedTeams.has(team.id))
			.map((team) => ({
				id: team.id,
				slug: team.slug,
				name: team.name,
				memberCount: team.memberCount,
			})),
		members: members
			.filter((member) => !grantedUsers.has(member.userId))
			.map((member) => ({
				userId: member.userId,
				username: member.username,
				displayName: member.displayName,
			})),
	}
}
