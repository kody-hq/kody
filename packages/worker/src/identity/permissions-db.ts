import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { PermissionString, RoleName } from '#universal/permissions.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type PermissionRow = {
	role_name: string
	action: string | null
	entity: string | null
	access: string | null
}

function formatPermissionString(row: {
	action: string
	entity: string
	access: string
}): PermissionString {
	return `${row.action}:${row.entity}:${row.access}` as PermissionString
}

export function parseUserRolesAndPermissionRows(
	rows: Array<PermissionRow> | null | undefined,
): { roles: Array<RoleName>; permissions: Array<PermissionString> } {
	const roleSet = new Set<RoleName>()
	const permissionSet = new Set<PermissionString>()
	for (const row of rows ?? []) {
		if (row.role_name === 'user' || row.role_name === 'admin') {
			roleSet.add(row.role_name)
		}
		const { action, entity, access } = row
		if (action && entity && access) {
			permissionSet.add(formatPermissionString({ action, entity, access }))
		}
	}

	return {
		roles: Array.from(roleSet).sort(),
		permissions: Array.from(permissionSet).sort(),
	}
}

/**
 * Same rows as {@link getUserRolesAndPermissions}, keyed by `users.stable_user_id`
 * so a caller can batch it with the user row it has not read yet.
 */
export function userRolesAndPermissionsByStableIdStatement(
	db: D1Database,
	stableUserId: string,
): D1PreparedStatement {
	return db
		.prepare(
			`SELECT DISTINCT r.name AS role_name, p.action, p.entity, p.access
			 FROM user_roles ur
			 INNER JOIN roles r ON r.id = ur.role_id
			 INNER JOIN users u ON u.id = ur.user_id
			 LEFT JOIN role_permissions rp ON rp.role_id = r.id
			 LEFT JOIN permissions p ON p.id = rp.permission_id
			 WHERE u.stable_user_id = ?${andLiveDeletedAtSql('u')}`,
		)
		.bind(stableUserId)
}

/**
 * Bump the personal org's access_epoch so every cached auth decision derived
 * from this user's roles (mcp-auth-cache.ts) misses on the next request.
 * Runs in the same batch as the user_roles write.
 */
const bumpPersonalOrgEpochForUserRowStatement = Effect.fn(
	'permissions-db.bumpPersonalOrgEpochForUserRowStatement',
)(function* (db: D1Database, userId: number) {
	return db
		.prepare(
			`UPDATE orgs
			 SET access_epoch = access_epoch + 1, updated_at = ?
			 WHERE id = (
			   SELECT stable_user_id FROM users WHERE id = ?${andLiveDeletedAtSql()}
			 )${andLiveDeletedAtSql()}`,
		)
		.bind(new Date(yield* Clock.currentTimeMillis).toISOString(), userId)
})

function changesOf(result: D1Result | undefined) {
	return result?.meta?.changes ?? 0
}

export const getUserRolesAndPermissions = Effect.fn(
	'permissions-db.getUserRolesAndPermissions',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<
	{ roles: Array<RoleName>; permissions: Array<PermissionString> },
	unknown
> {
	// LEFT JOIN permissions so role membership still resolves when a role has
	// no permission rows yet (background package callers need roles for admin
	// capability discovery and execute-time checks).
	const result = yield* d1(
		'permissions-db.getUserRolesAndPermissions.all',
		() =>
			db
				.prepare(
					`SELECT DISTINCT r.name AS role_name, p.action, p.entity, p.access
			 FROM user_roles ur
			 INNER JOIN roles r ON r.id = ur.role_id
			 LEFT JOIN role_permissions rp ON rp.role_id = r.id
			 LEFT JOIN permissions p ON p.id = rp.permission_id
			 WHERE ur.user_id = ?`,
				)
				.bind(userId)
				.all<PermissionRow>(),
	).pipe(Effect.mapError(outboundCause))

	return parseUserRolesAndPermissionRows(result.results)
})

/**
 * The site roles and permissions person `stableUserId` holds right now, read
 * from D1 (the background caller's roles are cached). Null when that person
 * is missing, deleted, being deleted, or suspended.
 */
export const getActiveStableUserRolesAndPermissions = Effect.fn(
	'permissions-db.getActiveStableUserRolesAndPermissions',
)(function* (
	db: D1Database,
	stableUserId: string,
): Effect.fn.Return<
	{
		roles: Array<RoleName>
		permissions: Array<PermissionString>
	} | null,
	unknown
> {
	const user = yield* d1(
		'permissions-db.getActiveStableUserRolesAndPermissions.first',
		() =>
			db
				.prepare(
					`SELECT id FROM users
			 WHERE stable_user_id = ?
			   AND suspended_at IS NULL AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(stableUserId)
				.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!user) return null
	return yield* getUserRolesAndPermissions(db, user.id)
})

function isMissingRbacTableError(error: unknown) {
	if (!(error instanceof Error)) return false
	const message = error.message.toLowerCase()
	return (
		message.includes('no such table: user_roles') ||
		message.includes('no such table: roles')
	)
}

/**
 * List stable user ids for every user holding the admin role. Returns an empty
 * list on pre-RBAC databases so callers can treat "no RBAC tables" as "no admins".
 */
export const listAdminStableUserIds = Effect.fn(
	'permissions-db.listAdminStableUserIds',
)(function* (db: D1Database): Effect.fn.Return<Array<string>, unknown> {
	const result1 = yield* Effect.gen(function* () {
		const result = yield* d1('permissions-db.listAdminStableUserIds.all', () =>
			db
				.prepare(
					`SELECT DISTINCT u.stable_user_id
				 FROM users u
				 INNER JOIN user_roles ur ON ur.user_id = u.id
				 INNER JOIN roles r ON r.id = ur.role_id
				 WHERE r.name = 'admin'${andLiveDeletedAtSql()}`,
				)
				.all<{ stable_user_id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return {
			value: [
				...new Set((result.results ?? []).map((row) => row.stable_user_id)),
			],
		} as const
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						if (isMissingRbacTableError(error)) return { value: [] } as const
						return yield* Effect.fail(error)
					}),
		),
	)
	return [...result1.value]
})

export const assignUserRole = Effect.fn('permissions-db.assignUserRole')(
	function* (input: {
		db: D1Database
		userId: number
		roleName: RoleName
	}): Effect.fn.Return<{ assigned: boolean }, unknown> {
		const [result] = yield* Effect.gen(function* () {
			const value3 = yield* bumpPersonalOrgEpochForUserRowStatement(
				input.db,
				input.userId,
			)
			return yield* d1('permissions-db.assignUserRole.batch', () =>
				input.db.batch([
					input.db
						.prepare(
							`INSERT OR IGNORE INTO user_roles (user_id, role_id)
				 SELECT ?, id FROM roles WHERE name = ?`,
						)
						.bind(input.userId, input.roleName),
					value3,
				]),
			).pipe(Effect.mapError(outboundCause))
		})
		return { assigned: changesOf(result) > 0 }
	},
)

export const removeUserRole = Effect.fn('permissions-db.removeUserRole')(
	function* (input: { db: D1Database; userId: number; roleName: RoleName }) {
		yield* Effect.gen(function* () {
			const value4 = yield* bumpPersonalOrgEpochForUserRowStatement(
				input.db,
				input.userId,
			)
			return yield* d1('permissions-db.removeUserRole.batch', () =>
				input.db.batch([
					input.db
						.prepare(
							`DELETE FROM user_roles
				 WHERE user_id = ?
				   AND role_id = (SELECT id FROM roles WHERE name = ?)`,
						)
						.bind(input.userId, input.roleName),
					value4,
				]),
			).pipe(Effect.mapError(outboundCause))
		})
	},
)

/**
 * Removes the admin role from a user only while at least one other admin
 * remains. The count check lives inside the DELETE statement so concurrent
 * removals cannot both pass a stale pre-check and leave zero admins.
 */
export const removeAdminRolePreservingLastAdmin = Effect.fn(
	'permissions-db.removeAdminRolePreservingLastAdmin',
)(function* (input: {
	db: D1Database
	userId: number
}): Effect.fn.Return<{ removed: boolean }, unknown> {
	const [result] = yield* Effect.gen(function* () {
		const value5 = yield* bumpPersonalOrgEpochForUserRowStatement(
			input.db,
			input.userId,
		)
		return yield* d1(
			'permissions-db.removeAdminRolePreservingLastAdmin.batch',
			() =>
				input.db.batch([
					input.db
						.prepare(
							`DELETE FROM user_roles
				 WHERE user_id = ?
				   AND role_id = (SELECT id FROM roles WHERE name = 'admin')
				   AND (
				     SELECT COUNT(DISTINCT ur.user_id)
				     FROM user_roles ur
				     INNER JOIN roles r ON r.id = ur.role_id
				     INNER JOIN users u ON u.id = ur.user_id AND u.deleted_at IS NULL
				     WHERE r.name = 'admin'
				   ) > 1`,
						)
						.bind(input.userId),
					value5,
				]),
		).pipe(Effect.mapError(outboundCause))
	})
	return { removed: changesOf(result) > 0 }
})
