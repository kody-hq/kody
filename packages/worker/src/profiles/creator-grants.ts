/** soft-delete-read-filter: opt-out (creator retries inspect revoked grants to avoid restoring access) */
import { grantTableForResource } from '#worker/repos/grants.ts'
import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'
import type { CreatedResource } from '#worker/orgs/creator-access.ts'
import { grantPermissionsStatements } from '#worker/orgs/grant-permissions.ts'
import { profileStatus } from './rules.ts'
import { loadProfileChain } from './store.ts'

/**
 * A profile that creates something gets `manage` on it (ADR 0092 creator
 * carve-out), alongside the acting person's own creator grant, so nothing is
 * stranded when the profile expires or is revoked. Both are origin `created`,
 * which an org transfer drops. Skips an inactive or foreign profile and any
 * resource the profile already has a live grant on. Idempotent.
 */
export async function planProfileCreatorGrants(input: {
	db: D1Database
	orgId: string
	profileId: string
	createdByUserId: string
	resources: ReadonlyArray<CreatedResource>
	neverRegrant?: boolean
	/** Only for a new room inserted in the same atomic batch as these grants. */
	chatCreationPermission?: 'chat:create' | 'chat:dm'
}): Promise<Array<Array<D1PreparedStatement>>> {
	const chain = await loadProfileChain(input.db, {
		orgId: input.orgId,
		profileId: input.profileId,
	})
	const self = chain.at(-1)
	if (!self || self.id !== input.profileId) return []
	if (self.acting_user_id !== input.createdByUserId) return []
	const now = new Date().toISOString()
	if (profileStatus(chain, now) !== 'active') return []
	const { chatCreationPermission } = input
	if (chatCreationPermission) {
		// Every layer must authorize starting this kind of conversation. Each
		// receives a grant on just the new room, so narrowing an ancestor later
		// still takes effect through the ordinary profile intersection.
		if (
			input.resources.length !== 1 ||
			input.resources[0]?.resourceType !== 'chat' ||
			chain.length !== self.depth ||
			chain.some((row) => row.acting_user_id !== input.createdByUserId)
		)
			return []
		// Check just the org grants, without reloading all room snapshots.
		// A retry on an existing (even deleted) room can never add ancestors.
		const held = await input.db
			.prepare(
				`SELECT COUNT(DISTINCT g.subject_id) AS profiles
				 FROM grants g JOIN grant_permissions p ON p.grant_id = g.id
				 WHERE g.org_id = ? AND g.resource_type = 'org' AND g.resource_id = g.org_id
				   AND g.subject_type = 'profile' AND g.subject_id IN (SELECT value FROM json_each(?))
				   AND g.deleted_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)
				   AND p.permission = ?
				   AND NOT EXISTS (SELECT 1 FROM chat_rooms WHERE org_id = ? AND id = ?)`,
			)
			.bind(
				input.orgId,
				JSON.stringify(chain.map((row) => row.id)),
				now,
				chatCreationPermission,
				input.orgId,
				input.resources[0].resourceId,
			)
			.first<{ profiles: number }>()
		if (held?.profiles !== chain.length) return []
	}
	const plans: Array<Array<D1PreparedStatement>> = []
	for (const resource of input.resources) {
		const table = grantTableForResource(resource.resourceType)
		const live = chatCreationPermission
			? null
			: await input.db
					.prepare(
						`SELECT 1 AS live FROM ${table}
				 WHERE org_id = ? AND resource_type = ? AND resource_id = ?
				   AND subject_type = 'profile' AND subject_id = ?
				   AND (deleted_at IS NULL OR ? = 1)`,
					)
					.bind(
						input.orgId,
						resource.resourceType,
						resource.resourceId,
						self.id,
						input.neverRegrant ? 1 : 0,
					)
					.first<{ live: number }>()
		if (live) continue
		const family = resource.family ?? resource.resourceType
		if (family === 'credential') continue
		const permissions = permissionsForGrantPreset(family, 'manage')
		for (const profile of chatCreationPermission ? chain : [self]) {
			const grantId = `grant_${crypto.randomUUID()}`
			plans.push([
				input.db
					.prepare(
						`INSERT INTO ${table} (
							id, org_id, resource_type, resource_id, subject_type, subject_id,
							preset, created_by_user_id, created_at, updated_at, origin, expires_at
						) VALUES (?, ?, ?, ?, 'profile', ?, 'manage', ?, ?, ?, 'created', NULL)`,
					)
					.bind(
						grantId,
						input.orgId,
						resource.resourceType,
						resource.resourceId,
						profile.id,
						input.createdByUserId,
						now,
						now,
					),
				...grantPermissionsStatements(
					input.db,
					grantId,
					permissions,
					'profile-only',
				),
			])
		}
	}
	return plans
}

export async function grantProfileCreatorAccess(
	input: Omit<
		Parameters<typeof planProfileCreatorGrants>[0],
		'chatCreationPermission'
	>,
): Promise<{ granted: number }> {
	let granted = 0
	for (const statements of await planProfileCreatorGrants(input)) {
		try {
			await input.db.batch(statements)
			granted += 1
		} catch (error) {
			if (String(error).includes('UNIQUE constraint failed')) continue
			throw error
		}
	}
	return { granted }
}
