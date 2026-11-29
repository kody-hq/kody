import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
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
 * name).
 */
export const listOrgGrantsForView = Effect.fn(
	'orgs/org-grants-view.listOrgGrantsForView',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<Array<ListedOrgGrant>, unknown> {
	const grants = yield* listGrants({ db, orgId })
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

	const [users, teams, packages, credentials] = yield* Effect.all(
		[
			userIds.length === 0
				? Effect.sync(
						() =>
							[] as Array<{
								user_id: string
								username: string | null
								display_name: string | null
							}>,
					)
				: Effect.flatMap(
						d1('orgs/org-grants-view.listOrgGrantsForView.all', () =>
							db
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
								}>(),
						).pipe(Effect.mapError(outboundCause)),
						(result) =>
							Effect.sync(() => {
								return result.results ?? []
							}),
					),
			teamIds.length === 0
				? Effect.sync(
						() =>
							[] as Array<{
								id: string
								slug: string
								name: string
							}>,
					)
				: Effect.flatMap(
						d1('orgs/org-grants-view.listOrgGrantsForView.all', () =>
							db
								.prepare(
									`SELECT id, slug, name FROM teams
						 WHERE org_id = ?
						   AND deleted_at IS NULL
						   AND id IN (${teamIds.map(() => '?').join(', ')})`,
								)
								.bind(orgId, ...teamIds)
								.all<{ id: string; slug: string; name: string }>(),
						).pipe(Effect.mapError(outboundCause)),
						(result) =>
							Effect.sync(() => {
								return result.results ?? []
							}),
					),
			packageIds.length === 0
				? Effect.sync(
						() =>
							[] as Array<{
								id: string
								name: string | null
								kody_id: string | null
							}>,
					)
				: Effect.flatMap(
						d1('orgs/org-grants-view.listOrgGrantsForView.all', () =>
							db
								.prepare(
									`SELECT id, name, kody_id FROM saved_packages
						 WHERE deleted_at IS NULL
						   AND id IN (${packageIds.map(() => '?').join(', ')})`,
								)
								.bind(...packageIds)
								.all<{
									id: string
									name: string | null
									kody_id: string | null
								}>(),
						).pipe(Effect.mapError(outboundCause)),
						(result) =>
							Effect.sync(() => {
								return result.results ?? []
							}),
					),
			legacy(
				'orgs/org-grants-view.listOrgGrantsForView.listOrgCredentialsByIds',
				() => listOrgCredentialsByIds(db, orgId, credentialIds),
			),
		],
		{ concurrency: 'unbounded' },
	)

	const userById = new Map(users.map((row) => [row.user_id, row]))
	const teamById = new Map(teams.map((row) => [row.id, row]))
	const packageById = new Map(packages.map((row) => [row.id, row]))

	return grants.map((grant) =>
		toOrgGrantView(grant, userById, teamById, packageById, credentials),
	)
})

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
