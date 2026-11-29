// effect-edge: framework callbacks and background work cross the Promise boundary
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * soft-delete-read-filter: opt-out — person lookup reads `users.deleted_at`
 * so a tombstoned person cannot fall through to a leftover personal org row.
 */
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { AccountSuspendedError } from '#worker/account/account-suspension.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { getUserRolesAndPermissions } from './permissions-db.ts'
import { resolveDisplayName } from './username.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'

const backgroundMcpUserCacheTtlMs = 60_000
const backgroundMcpUserCacheMaxEntries = 1_000

const backgroundMcpUserCaches = createPromiseLruCacheByBinding<McpUserContext>({
	ttlMs: backgroundMcpUserCacheTtlMs,
	limit: backgroundMcpUserCacheMaxEntries,
})

function isMissingRbacTableError(error: unknown) {
	if (!(error instanceof Error)) return false
	const message = error.message.toLowerCase()
	return (
		message.includes('no such table: user_roles') ||
		message.includes('no such table: roles') ||
		message.includes('no such table: role_permissions') ||
		message.includes('no such table: permissions')
	)
}

function backgroundMcpUserNotFound(userId: string) {
	return new Error(`Background MCP user was not found: ${userId}`)
}

function isMissingOrgsTableError(error: unknown) {
	return error instanceof Error && /no such table:\s*orgs/i.test(error.message)
}

/**
 * Person accounts and team orgs share the owner-id space that package jobs,
 * invokes, and saved-package projection pass into this lookup. A live team
 * org has no `users` row. Resolve that id as the org here so callers do not
 * each decide between a person and an org. A person id still wins: a deleting
 * or soft-deleted user is missing even when a personal org remains.
 */
const loadBackgroundTeamOrg = Effect.fn(
	'background-mcp-user.loadBackgroundTeamOrg',
)(function* (
	db: D1Database,
	ownerId: string,
): Effect.fn.Return<McpUserContext, unknown> {
	let org!: {
		slug: string
		display_name: string | null
		suspended_at: string | null
		deleting_at: string | null
	} | null
	yield* Effect.gen(function* () {
		org = yield* d1('background-mcp-user.loadBackgroundTeamOrg.first', () =>
			db
				.prepare(
					`SELECT slug, display_name, suspended_at, deleting_at
				 FROM orgs
				 WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(ownerId)
				.first<{
					slug: string
					display_name: string | null
					suspended_at: string | null
					deleting_at: string | null
				}>(),
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						if (isMissingOrgsTableError(error)) {
							return yield* Effect.fail(backgroundMcpUserNotFound(ownerId))
						}
						return yield* Effect.fail(error)
					}),
		),
	)
	if (!org || org.deleting_at) {
		return yield* Effect.fail(backgroundMcpUserNotFound(ownerId))
	}
	if (org.suspended_at) {
		return yield* Effect.fail(new AccountSuspendedError())
	}
	const displayName = org.display_name?.trim() || org.slug
	return {
		userId: personIdFromStored(ownerId),
		email: '',
		username: org.slug,
		displayName,
		roles: ['user'],
		permissions: [],
	}
})

const loadBackgroundMcpUser = Effect.fn(
	'background-mcp-user.loadBackgroundMcpUser',
)(function* (
	db: D1Database,
	userId: string,
): Effect.fn.Return<McpUserContext, unknown> {
	const user = yield* d1(
		'background-mcp-user.loadBackgroundMcpUser.first',
		() =>
			db
				.prepare(
					`SELECT id, email, username, display_name, stable_user_id,
				personal_org_id, suspended_at, deleting_at, deleted_at, guest_expires_at
			 FROM users
			 WHERE stable_user_id = ? OR personal_org_id = ?`,
				)
				.bind(userId, userId)
				.first<{
					id: number
					email: string
					username: string
					display_name: string | null
					stable_user_id: string
					personal_org_id: string | null
					suspended_at: string | null
					deleting_at: string | null
					deleted_at: string | null
					guest_expires_at?: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!user) {
		return yield* loadBackgroundTeamOrg(db, userId)
	}
	if (user.deleting_at || user.deleted_at) {
		return yield* Effect.fail(backgroundMcpUserNotFound(userId))
	}
	if (user.suspended_at) {
		return yield* Effect.fail(new AccountSuspendedError())
	}
	const profileDisplayName = user.display_name?.trim()

	// Package jobs filter the capability registry by role.
	// Omitting roles hides admin_* tools as "not found" even for admin owners.
	let roles: McpUserContext['roles'] = []
	let permissions: McpUserContext['permissions'] = []
	yield* Effect.gen(function* () {
		;({ roles, permissions } = yield* getUserRolesAndPermissions(db, user.id))
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.sync(() => {
						const error = Cause.squash(cause4)
						if (!isMissingRbacTableError(error)) {
							console.error(
								'Failed to load roles for background MCP user:',
								error,
							)
						}
					}),
		),
	)
	// Some test / pre-RBAC schemas have roles + user_roles but no permission
	// tables; still surface role membership for capability filtering.
	if ((roles?.length ?? 0) === 0) {
		yield* Effect.gen(function* () {
			const roleResult = yield* d1(
				'background-mcp-user.loadBackgroundMcpUser.all',
				() =>
					db
						.prepare(
							`SELECT DISTINCT r.name AS role_name
					 FROM user_roles ur
					 INNER JOIN roles r ON r.id = ur.role_id
					 WHERE ur.user_id = ?`,
						)
						.bind(user.id)
						.all<{ role_name: string }>(),
			).pipe(Effect.mapError(outboundCause))
			roles = (roleResult.results ?? [])
				.map((row) => row.role_name)
				.filter(
					(name): name is 'user' | 'admin' =>
						name === 'user' || name === 'admin',
				)
				.sort()
		}).pipe(
			Effect.catchCause((cause6) =>
				Cause.hasInterrupts(cause6)
					? Effect.failCause(cause6)
					: Effect.sync(() => {
							const error = Cause.squash(cause6)
							if (!isMissingRbacTableError(error)) {
								console.error(
									'Failed to load role names for background MCP user:',
									error,
								)
							}
						}),
			),
		)
	}

	const personId = personIdFromStored(user.stable_user_id)
	return {
		userId: personId,
		email: user.email,
		username: user.username,
		displayName:
			profileDisplayName ||
			resolveDisplayName({
				email: user.email,
				username: user.username,
			}),
		personalOrgId: personalOrgIdFromUserRow({
			personal_org_id: user.personal_org_id,
			stable_user_id: user.stable_user_id,
		}),
		...(user.guest_expires_at ? { guestExpiresAt: user.guest_expires_at } : {}),
		roles,
		permissions,
	}
})

/**
 * Resolve account identity for background execution from an owner id.
 *
 * The id is a person (`users.stable_user_id`), that person's personal org
 * (`users.personal_org_id`), or a team org (`orgs.id` with no users row).
 * This is the only place that distinction is made. Callers keep passing the
 * storage owner id.
 *
 * This is the suspension choke point for background lanes (jobs, package
 * invocations and subscriptions, workflows, realtime hooks):
 * a suspended person or team org throws `AccountSuspendedError` instead of
 * resolving.
 *
 * The short per-binding cache deduplicates nested and bursty package calls
 * while allowing account profile changes to propagate without isolate-wide
 * invalidation machinery, so a new suspension reaches an isolate that already
 * cached the account within the cache TTL. Rejected reads (including
 * suspension) are evicted immediately, so unsuspending takes effect at once.
 */
export const resolveBackgroundMcpUser = Effect.fn(
	'background-mcp-user.resolveBackgroundMcpUser',
)(function* (
	db: D1Database,
	userId: string,
): Effect.fn.Return<McpUserContext, unknown> {
	return yield* legacy(
		'background-mcp-user.resolveBackgroundMcpUser.getOrCreate',
		() =>
			backgroundMcpUserCaches.for(db).getOrCreate({
				cacheKey: userId,
				create: () =>
					runEdge(
						Effect.gen(function* () {
							return yield* loadBackgroundMcpUser(db, userId)
						}),
					),
			}),
	)
})
