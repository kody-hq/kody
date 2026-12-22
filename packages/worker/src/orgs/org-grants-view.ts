import { chunkArray } from '@kody-internal/shared/chunk.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { filterChatGrants } from '#worker/orgs/chat-grant-targets.ts'
import {
	listOrgCredentialsByIds,
	type CredentialKind,
	type OrgCredential,
} from '#worker/credentials/credential-ids.ts'
import {
	listGrants,
	type GrantSubjectType,
	type GrantView,
} from '#worker/orgs/access-writes.ts'

export type ListedOrgGrant = {
	id: string
	resourceType: string
	resourceId: string
	resourceLabel: string
	subjectType: GrantSubjectType
	subjectId: string
	subjectLabel: string
	preset: string | null
	presetLabel: string | null
	permissions: Array<string>
	createdAt: string
}

function presetLabel(preset: string | null) {
	if (!preset) return null
	switch (preset) {
		case 'read':
			return 'Read'
		case 'use':
			return 'Use'
		case 'contribute':
			return 'Contribute'
		case 'manage':
			return 'Manage'
		default:
			return preset
	}
}

function credentialKindLabel(kind: CredentialKind) {
	switch (kind) {
		case 'secret':
			return 'Secret'
		case 'integration':
			return 'Integration'
		case 'mcp-server':
			return 'MCP server'
		case 'vault':
			return 'Vault'
		default: {
			const exhaustive: never = kind
			throw new Error(`Unhandled credential kind: ${String(exhaustive)}`)
		}
	}
}

/**
 * Grants for an organization with display labels for subjects and common
 * resources (packages by kody id / name, credentials by kind and current
 * name). Only objects the organization owns are labeled; a grant naming
 * anything else shows its opaque id. Chat grants require a viewer with
 * access to that room, even to list the grant.
 */
export async function listOrgGrantsForView(
	db: D1Database,
	orgId: string,
	loadedGrants?: ReadonlyArray<GrantView>,
	viewer?: { env: Env; request: RequestContext },
): Promise<Array<ListedOrgGrant>> {
	const { grants, rooms } = await filterChatGrants(
		loadedGrants ?? (await listGrants({ db, orgId })),
		viewer?.request.org.id === orgId ? viewer : undefined,
	)
	if (grants.length === 0) return []

	const userIds = [
		...new Set(
			grants
				.filter((grant) => grant.subjectType === 'user')
				.map((grant) => grant.subjectId),
		),
	]
	const teamIds = [
		...new Set(
			grants
				.filter((grant) => grant.subjectType === 'team')
				.map((grant) => grant.subjectId),
		),
	]
	const packageIds = [
		...new Set(
			grants
				.filter(
					(grant) =>
						grant.resourceType === 'package' || grant.resourceType === 'app',
				)
				.map((grant) => grant.resourceId),
		),
	]

	const credentialIds = grants
		.filter((grant) => grant.resourceType === 'credential')
		.map((grant) => grant.resourceId)

	const [users, teams, packages, credentials] = await Promise.all([
		userIds.length === 0
			? Promise.resolve(
					[] as Array<{
						user_id: string
						username: string | null
						display_name: string | null
					}>,
				)
			: db
					.prepare(
						`SELECT stable_user_id AS user_id, username, display_name
						 FROM users
						 WHERE deleted_at IS NULL
						   AND stable_user_id IN (${userIds.map(() => '?').join(', ')})`,
					)
					.bind(...userIds)
					.all<{
						user_id: string
						username: string | null
						display_name: string | null
					}>()
					.then((result) => result.results ?? []),
		teamIds.length === 0
			? Promise.resolve(
					[] as Array<{
						id: string
						slug: string
						name: string
					}>,
				)
			: db
					.prepare(
						`SELECT id, slug, name FROM teams
						 WHERE org_id = ?
						   AND deleted_at IS NULL
						   AND id IN (${teamIds.map(() => '?').join(', ')})`,
					)
					.bind(orgId, ...teamIds)
					.all<{ id: string; slug: string; name: string }>()
					.then((result) => result.results ?? []),
		packageIds.length === 0
			? Promise.resolve(
					[] as Array<{
						id: string
						name: string | null
						kody_id: string | null
					}>,
				)
			: // D1 binds at most 100 parameters; one is the org id.
				Promise.all(
					chunkArray(packageIds, 90).map((batch) =>
						db
							.prepare(
								`SELECT id, name, kody_id FROM saved_packages
								 WHERE user_id = ?
								   AND deleted_at IS NULL
								   AND id IN (${batch.map(() => '?').join(', ')})`,
							)
							.bind(orgId, ...batch)
							.all<{
								id: string
								name: string | null
								kody_id: string | null
							}>()
							.then((result) => result.results ?? []),
					),
				).then((batches) => batches.flat()),
		listOrgCredentialsByIds(db, orgId, credentialIds),
	])

	const userById = new Map(users.map((row) => [row.user_id, row]))
	const teamById = new Map(teams.map((row) => [row.id, row]))
	const packageById = new Map(packages.map((row) => [row.id, row]))

	return grants.map((grant) =>
		toOrgGrantView(grant, userById, teamById, packageById, credentials, rooms),
	)
}

function toOrgGrantView(
	grant: GrantView,
	userById: Map<
		string,
		{ user_id: string; username: string | null; display_name: string | null }
	>,
	teamById: Map<string, { id: string; slug: string; name: string }>,
	packageById: Map<
		string,
		{ id: string; name: string | null; kody_id: string | null }
	>,
	credentialById: Map<string, OrgCredential>,
	rooms: ReadonlyMap<string, string>,
): ListedOrgGrant {
	let subjectLabel = grant.subjectId
	if (grant.subjectType === 'user') {
		const user = userById.get(grant.subjectId)
		subjectLabel = user?.username
			? `@${user.username}`
			: user?.display_name?.trim() || grant.subjectId
	} else if (grant.subjectType === 'org') {
		subjectLabel = 'Everyone in this organization'
	} else {
		const team = teamById.get(grant.subjectId)
		subjectLabel = team ? `${team.name} (@${team.slug})` : grant.subjectId
	}

	let resourceLabel = `${grant.resourceType}:${grant.resourceId}`
	if (grant.resourceType === 'package' || grant.resourceType === 'app') {
		const pkg = packageById.get(grant.resourceId)
		if (pkg?.kody_id) resourceLabel = pkg.name?.trim() || pkg.kody_id
		else if (pkg?.name?.trim()) resourceLabel = pkg.name.trim()
	} else if (grant.resourceType === 'chat') {
		resourceLabel = rooms.get(grant.resourceId) ?? resourceLabel
	} else if (grant.resourceType === 'credential') {
		const credential = credentialById.get(grant.resourceId)
		resourceLabel = credential
			? `${credentialKindLabel(credential.kind)} ${credential.name}`
			: 'Deleted credential'
	} else if (grant.resourceType === 'org') {
		resourceLabel = 'Organization'
	}

	return {
		id: grant.id,
		resourceType: grant.resourceType,
		resourceId: grant.resourceId,
		resourceLabel,
		subjectType: grant.subjectType,
		subjectId: grant.subjectId,
		subjectLabel,
		preset: grant.preset,
		presetLabel: presetLabel(grant.preset),
		permissions: grant.permissions,
		createdAt: grant.createdAt,
	}
}
