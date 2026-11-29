import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	type GrantPreset,
	permissionsForGrantPreset,
} from '@kody-internal/shared/grant-presets.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { experimentOffMessage } from '#universal/feature-flags/experiments.ts'
import { isProfilesEnabledFor } from './flag.ts'
import {
	maxGrantsPerProfile,
	profileStatus,
	type ProfileGrantResourceType,
} from './rules.ts'
import { loadProfileChain, loadProfileGrants } from './store.ts'

/**
 * Package grants to a profile (ADR 0092), made from the package's
 * Collaborators tab or `packageCollaboratorSet` with `profile_id`. The writer
 * caps the grant by every ancestor's snapshot; at run time the chain and the
 * acting person still intersect, so a grant here never widens the person.
 */
export type PackageProfileGrant = {
	grantId: string
	profileId: string
	profileName: string
	depth: number
	actingUserId: string
	permissions: Array<OrgPermission>
	createdAt: string
	active: boolean
}

export const grantPackageToProfile = Effect.fn(
	'profiles/package-grants.grantPackageToProfile',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	request: RequestContext
	packageId: string
	profileId: string
	preset: GrantPreset
}): Effect.fn.Return<{ grantId: string }, unknown> {
	return yield* grantResourceToProfile({
		env: input.env,
		request: input.request,
		profileId: input.profileId,
		resource: { type: 'package', id: input.packageId, label: 'this package' },
		preset: input.preset,
		permissions: [...permissionsForGrantPreset('package', input.preset)],
		ifParentLacks: 'Give the parent access first, or pick a smaller preset.',
	})
})

/**
 * Gives one of the caller's own active profiles a grant on one resource,
 * replacing the profile's live grant there. Every parent profile must already
 * hold each permission, and a caller acting as a profile reaches only its
 * sub-profiles. Whether the person holds them is the caller's check.
 */
export const grantResourceToProfile = Effect.fn(
	'profiles/package-grants.grantResourceToProfile',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	request: RequestContext
	profileId: string
	resource: {
		type: ProfileGrantResourceType
		id: string
		label: string
		/**
		 * The org that owns the resource when it is not the request's org: an
		 * app another org shared with the person. The grant is stored there.
		 */
		orgId?: string
	}
	preset: GrantPreset | null
	permissions: ReadonlyArray<OrgPermission>
	ifParentLacks: string
}): Effect.fn.Return<{ grantId: string; profileName: string }, unknown> {
	const { env, request, resource } = input
	const permissions = [...new Set(input.permissions)]
	const db = env.APP_DB
	const orgId = request.org.id
	if (
		!request.actor ||
		!(yield* isProfilesEnabledFor(db, request.actor.userId, orgId))
	) {
		return yield* Effect.fail(
			new McpCallerError(experimentOffMessage('profiles')),
		)
	}
	const chain = yield* loadProfileChain(db, {
		orgId,
		profileId: input.profileId,
	})
	const self = chain.at(-1)
	// A package app's hidden profile gets access only from publish.
	if (!self || self.id !== input.profileId || self.package_app_id) {
		return yield* Effect.fail(
			new McpCallerError('No profile with that id in this organization.'),
		)
	}
	if (self.acting_user_id !== request.actor.userId) {
		return yield* Effect.fail(
			new McpCallerError(
				'You can only give access to your own profiles. Ask the person who owns this profile to add it.',
			),
		)
	}
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	if (profileStatus(chain, now) !== 'active') {
		return yield* Effect.fail(
			new McpCallerError(
				`Profile "${self.name}" is no longer active, so it cannot be given access.`,
			),
		)
	}
	const key = `${resource.type}:${resource.id}`
	const ancestors = chain.slice(0, -1)
	// A caller acting as a profile only passes access down: its own grant, or
	// a profile outside its sub-profiles, would get what its creator withheld.
	const actingAs = request.credential.profileId
	if (actingAs && !ancestors.some((ancestor) => ancestor.id === actingAs)) {
		return yield* Effect.fail(
			new McpCallerError(
				`A profile can only give access to its own sub-profiles, and "${self.name}" is not one of them. The person this profile acts for can do it signed in as themselves.`,
			),
		)
	}
	const grants = yield* loadProfileGrants(db, {
		orgId: null,
		profileIds: chain.map((row) => row.id),
	})
	const resourceOrgId = resource.orgId ?? orgId
	for (const ancestor of ancestors.toReversed()) {
		const held = new Set(
			(grants.get(ancestor.id) ?? [])
				.filter((grant) => `${grant.resourceType}:${grant.resourceId}` === key)
				.flatMap((grant) => grant.permissions),
		)
		const missing = permissions.find((permission) => !held.has(permission))
		if (missing) {
			return yield* Effect.fail(
				new McpCallerError(
					`Parent profile "${ancestor.name}" does not hold ${missing} on ${resource.label}, so "${self.name}" cannot get it. ${input.ifParentLacks}`,
				),
			)
		}
	}
	const others = (grants.get(self.id) ?? []).filter(
		(grant) => `${grant.resourceType}:${grant.resourceId}` !== key,
	)
	if (others.length >= maxGrantsPerProfile) {
		return yield* Effect.fail(
			new McpCallerError(
				`Profile "${self.name}" already has ${maxGrantsPerProfile} grants, the most a profile can hold.`,
			),
		)
	}
	const grantId = `grant_${crypto.randomUUID()}`
	const statements: Array<D1PreparedStatement> = [
		db
			.prepare(
				`UPDATE grants SET deleted_at = ?, updated_at = ?
				 WHERE org_id = ? AND subject_type = 'profile' AND subject_id = ?
				   AND resource_type = ? AND resource_id = ?
				   AND deleted_at IS NULL`,
			)
			.bind(now, now, resourceOrgId, self.id, resource.type, resource.id),
		db
			.prepare(
				`INSERT INTO grants (
					id, org_id, resource_type, resource_id, subject_type, subject_id,
					preset, created_by_user_id, created_at, updated_at, origin, expires_at
				) VALUES (?, ?, ?, ?, 'profile', ?, ?, ?, ?, ?, 'manual', NULL)`,
			)
			.bind(
				grantId,
				resourceOrgId,
				resource.type,
				resource.id,
				self.id,
				input.preset,
				request.actor.userId,
				now,
				now,
			),
		...permissions.map((permission) =>
			db
				.prepare(
					`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
				)
				.bind(grantId, permission),
		),
	]
	yield* d1('profiles/package-grants.grantResourceToProfile.batch', () =>
		db.batch(statements),
	).pipe(Effect.mapError(outboundCause))
	return { grantId, profileName: self.name }
})

/** Soft-deletes one live profile grant by id; false when none matched. */
export const removeProfileGrant = Effect.fn(
	'profiles/package-grants.removeProfileGrant',
)(function* (input: {
	db: D1Database
	orgId: string
	grantId: string
}): Effect.fn.Return<boolean, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'profiles/package-grants.removeProfileGrant.run',
		() =>
			input.db
				.prepare(
					`UPDATE grants SET deleted_at = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND subject_type = 'profile'
			   AND deleted_at IS NULL`,
				)
				.bind(now, now, input.grantId, input.orgId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

/** Soft-deletes one profile grant on the package; false when none matched. */
export const removePackageProfileGrant = Effect.fn(
	'profiles/package-grants.removePackageProfileGrant',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	grantId: string
}): Effect.fn.Return<boolean, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'profiles/package-grants.removePackageProfileGrant.run',
		() =>
			input.db
				.prepare(
					`UPDATE grants SET deleted_at = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND subject_type = 'profile'
			   AND resource_type = 'package' AND resource_id = ?
			   AND deleted_at IS NULL`,
				)
				.bind(now, now, input.grantId, input.orgId, input.packageId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

export const listPackageProfileGrants = Effect.fn(
	'profiles/package-grants.listPackageProfileGrants',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
}): Effect.fn.Return<Array<PackageProfileGrant>, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'profiles/package-grants.listPackageProfileGrants.all',
		() =>
			input.db
				.prepare(
					`SELECT g.id AS grant_id, g.created_at, p.id AS profile_id, p.name,
				p.depth, p.acting_user_id, p.revoked_at, p.expires_at, gp.permission
			 FROM grants g
			 JOIN profiles p ON p.id = g.subject_id AND p.org_id = g.org_id
			 JOIN grant_permissions gp ON gp.grant_id = g.id
			 WHERE g.org_id = ? AND g.subject_type = 'profile'
			   AND p.package_app_id IS NULL
			   AND g.resource_type = 'package' AND g.resource_id = ?
			   AND g.deleted_at IS NULL
			 ORDER BY p.name ASC, g.id ASC, gp.permission ASC`,
				)
				.bind(input.orgId, input.packageId)
				.all<{
					grant_id: string
					created_at: string
					profile_id: string
					name: string
					depth: number
					acting_user_id: string
					revoked_at: string | null
					expires_at: string | null
					permission: OrgPermission
				}>(),
	).pipe(Effect.mapError(outboundCause))
	const byGrant = new Map<string, PackageProfileGrant>()
	for (const row of result.results) {
		let grant = byGrant.get(row.grant_id)
		if (!grant) {
			grant = {
				grantId: row.grant_id,
				profileId: row.profile_id,
				profileName: row.name,
				depth: row.depth,
				actingUserId: row.acting_user_id,
				permissions: [],
				createdAt: row.created_at,
				active:
					row.revoked_at === null &&
					(row.expires_at === null || row.expires_at > now),
			}
			byGrant.set(row.grant_id, grant)
		}
		grant.permissions.push(row.permission)
	}
	const grants = [...byGrant.values()]
	const inactive = yield* inactiveProfileChains(input.db, {
		orgId: input.orgId,
		profileIds: grants.filter((g) => g.active).map((g) => g.profileId),
		now,
	})
	for (const grant of grants) {
		if (inactive.has(grant.profileId)) grant.active = false
	}
	return grants
})

/**
 * The given profiles whose chain holds a revoked or expired row, in one
 * recursive query however many profiles are passed.
 */
const inactiveProfileChains = Effect.fn(
	'profiles/package-grants.inactiveProfileChains',
)(function* (
	db: D1Database,
	input: { orgId: string; profileIds: Array<string>; now: string },
): Effect.fn.Return<Set<string>, unknown> {
	if (input.profileIds.length === 0) return new Set()
	const result = yield* d1(
		'profiles/package-grants.inactiveProfileChains.all',
		() =>
			db
				.prepare(
					`WITH RECURSIVE walk(start_id, parent_profile_id, revoked_at, expires_at) AS (
			   SELECT id, parent_profile_id, revoked_at, expires_at FROM profiles
			   WHERE org_id = ? AND id IN (SELECT value FROM json_each(?))
			   UNION ALL
			   SELECT w.start_id, p.parent_profile_id, p.revoked_at, p.expires_at
			   FROM profiles p JOIN walk w ON p.id = w.parent_profile_id
			   WHERE p.org_id = ?
			 )
			 SELECT DISTINCT start_id FROM walk
			 WHERE revoked_at IS NOT NULL
			    OR (expires_at IS NOT NULL AND expires_at <= ?)`,
				)
				.bind(
					input.orgId,
					JSON.stringify(input.profileIds),
					input.orgId,
					input.now,
				)
				.all<{ start_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return new Set(result.results.map((row) => row.start_id))
})

/** The viewer's own active profiles in the org, for the "Add a profile" picker. */
export const listGrantableProfiles = Effect.fn(
	'profiles/package-grants.listGrantableProfiles',
)(function* (input: {
	db: D1Database
	orgId: string
	actingUserId: string
}): Effect.fn.Return<
	Array<{ id: string; name: string; depth: number }>,
	unknown
> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'profiles/package-grants.listGrantableProfiles.all',
		() =>
			input.db
				.prepare(
					`SELECT id, name, depth FROM profiles
			 WHERE org_id = ? AND acting_user_id = ? AND revoked_at IS NULL
			   AND package_app_id IS NULL
			   AND (expires_at IS NULL OR expires_at > ?)
			 ORDER BY depth ASC, name ASC`,
				)
				.bind(input.orgId, input.actingUserId, now)
				.all<{ id: string; name: string; depth: number }>(),
	).pipe(Effect.mapError(outboundCause))
	const inactive = yield* inactiveProfileChains(input.db, {
		orgId: input.orgId,
		profileIds: result.results.map((row) => row.id),
		now,
	})
	return result.results.filter((row) => !inactive.has(row.id))
})
