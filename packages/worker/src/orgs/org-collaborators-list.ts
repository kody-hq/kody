import { maxD1BoundParameters } from '@kody-internal/shared/chunk.ts'
import { allInChunks } from '#worker/d1-chunked-reads.ts'
import { listGrants, type GrantView } from '#worker/orgs/access-writes.ts'

export type ListedOutsideCollaborator = {
	userId: string
	username: string | null
	displayName: string | null
	avatarKey: string | null
	grants: Array<GrantView>
}

/**
 * People who hold a live user grant on this organization but have no live
 * membership — outside collaborators. Team-mediated access alone does not
 * list them here; those people still need a direct user grant or membership.
 */
export async function listOutsideCollaborators(
	db: D1Database,
	orgId: string,
	loadedGrants?: ReadonlyArray<GrantView>,
): Promise<Array<ListedOutsideCollaborator>> {
	const grants =
		loadedGrants?.filter((grant) => grant.subjectType === 'user') ??
		(await listGrants({
			db,
			orgId,
			subjectType: 'user',
		}))
	if (grants.length === 0) return []

	const byUser = new Map<string, Array<GrantView>>()
	for (const grant of grants) {
		const existing = byUser.get(grant.subjectId)
		if (existing) existing.push(grant)
		else byUser.set(grant.subjectId, [grant])
	}

	const userIds = [...byUser.keys()]
	// D1 binds at most 100 parameters per statement; one here is the org id.
	const members = await allInChunks<{ user_id: string }, string>(
		db,
		userIds,
		maxD1BoundParameters - 1,
		(chunk) =>
			db
				.prepare(
					`SELECT user_id FROM org_memberships
					 WHERE org_id = ?
					   AND deleted_at IS NULL
					   AND user_id IN (${chunk.map(() => '?').join(', ')})`,
				)
				.bind(orgId, ...chunk),
	)
	const memberIds = new Set(members.map((row) => row.user_id))

	const collaboratorIds = userIds.filter((id) => !memberIds.has(id))
	if (collaboratorIds.length === 0) return []

	const people = await allInChunks<
		{
			user_id: string
			username: string | null
			display_name: string | null
			avatar_key: string | null
		},
		string
	>(db, collaboratorIds, maxD1BoundParameters, (chunk) =>
		db
			.prepare(
				`SELECT stable_user_id AS user_id,
				        username,
				        display_name,
				        avatar_key
				 FROM users
				 WHERE deleted_at IS NULL
				   AND stable_user_id IN (${chunk.map(() => '?').join(', ')})`,
			)
			.bind(...chunk),
	)
	const identity = new Map(people.map((row) => [row.user_id, row]))

	return collaboratorIds
		.map((userId) => {
			const person = identity.get(userId)
			return {
				userId,
				username: person?.username ?? null,
				displayName: person?.display_name ?? null,
				avatarKey: person?.avatar_key ?? null,
				grants: byUser.get(userId) ?? [],
			}
		})
		.sort((left, right) => {
			const leftKey = left.username ?? left.userId
			const rightKey = right.username ?? right.userId
			return leftKey.localeCompare(rightKey)
		})
}
