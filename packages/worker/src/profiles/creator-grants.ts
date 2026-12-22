/** soft-delete-read-filter: opt-out (creator retries inspect revoked grants to avoid restoring access) */
import { grantTableForResource } from '#worker/repos/grants.ts'
import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'
import type { CreatedResource } from '#worker/orgs/creator-access.ts'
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
	const plans: Array<Array<D1PreparedStatement>> = []
	for (const resource of input.resources) {
		const table = grantTableForResource(resource.resourceType)
		const live = await input.db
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
					self.id,
					input.createdByUserId,
					now,
					now,
				),
			...permissions.map((permission) =>
				input.db
					.prepare(
						`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
					)
					.bind(grantId, permission),
			),
		])
	}
	return plans
}

export async function grantProfileCreatorAccess(
	input: Parameters<typeof planProfileCreatorGrants>[0],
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
