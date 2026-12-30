/**
 * soft-delete-read-filter: opt-out — person lookup reads `users.deleted_at`
 * so a tombstoned person cannot fall through to a leftover personal org row.
 */
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { AccountSuspendedError } from '#worker/account/account-suspension.ts'
import { readsD1Replica } from '#worker/d1-replica-reads.ts'
import { isRetryableD1LockError } from '#worker/d1-retry.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { getUserRolesAndPermissions } from './permissions-db.ts'
import { resolveDisplayName } from './username.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
import {
	backgroundTeamOrgBinding,
	type RequestOrgBinding,
} from '#worker/request-context/request-context.ts'

const backgroundMcpUserCacheTtlMs = 60_000
const backgroundMcpUserCacheMaxEntries = 1_000

type BackgroundMcpUser = McpUserContext & {
	[backgroundTeamOrgBinding]?: RequestOrgBinding
}

const backgroundMcpUserCaches =
	createPromiseLruCacheByBinding<BackgroundMcpUser>({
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
	// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
	return new Error(`Background MCP user was not found: ${userId}`)
}

function isMissingOrgsTableError(error: unknown) {
	return error instanceof Error && /no such table:\s*orgs/i.test(error.message)
}

type BackgroundUserRow = {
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
}

type BackgroundOrgRow = {
	slug: string
	display_name: string | null
	suspended_at: string | null
	deleting_at: string | null
}

/**
 * Read the person and the org for an owner id in one D1 round trip. `org` only
 * means something when `user` is null.
 */
async function readBackgroundOwnerRows(
	db: D1Database,
	ownerId: string,
): Promise<{ user: BackgroundUserRow | null; org: BackgroundOrgRow | null }> {
	const userRead = db
		.prepare(
			`SELECT id, email, username, display_name, stable_user_id,
				personal_org_id, suspended_at, deleting_at, deleted_at, guest_expires_at
			 FROM users
			 WHERE stable_user_id = ? OR personal_org_id = ?`,
		)
		.bind(ownerId, ownerId)
	const orgRead = db
		.prepare(
			`SELECT slug, display_name, suspended_at, deleting_at
			 FROM orgs
			 WHERE id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(ownerId)
	// A failed replica read must replay the whole request on the primary.
	const canReadAgain = !readsD1Replica()
	try {
		const [users, orgs] = await db.batch([userRead, orgRead])
		return {
			user: (users?.results[0] as BackgroundUserRow | undefined) ?? null,
			org: (orgs?.results[0] as BackgroundOrgRow | undefined) ?? null,
		}
	} catch (error) {
		// One failed statement fails the batch, so a missing `orgs` table would
		// also fail people. D1 documents automatic retries for read-only queries
		// but not for batches, so a transient failure uses single reads too.
		const readSeparately =
			isMissingOrgsTableError(error) ||
			(canReadAgain && isRetryableD1LockError(error))
		if (!readSeparately) throw error
	}
	const user = await userRead.first<BackgroundUserRow>()
	if (user) return { user, org: null }
	try {
		return { user: null, org: await orgRead.first<BackgroundOrgRow>() }
	} catch (error) {
		if (isMissingOrgsTableError(error)) return { user: null, org: null }
		throw error
	}
}

/**
 * Person accounts and team orgs share the owner-id space that package jobs,
 * invokes, and saved-package projection pass into this lookup. A live team
 * org has no `users` row. Resolve that id as the org here so callers do not
 * each decide between a person and an org. A person id still wins: a deleting
 * or soft-deleted user is missing even when a personal org remains.
 */
function backgroundTeamOrgUser(
	ownerId: string,
	org: BackgroundOrgRow | null,
): BackgroundMcpUser {
	if (!org || org.deleting_at) {
		throw backgroundMcpUserNotFound(ownerId)
	}
	if (org.suspended_at) {
		throw new AccountSuspendedError()
	}
	const displayName = org.display_name?.trim() || org.slug
	return {
		userId: personIdFromStored(ownerId),
		email: '',
		username: org.slug,
		displayName,
		roles: ['user'],
		permissions: [],
		[backgroundTeamOrgBinding]: {
			org: { id: ownerIdFromStored(ownerId), slug: org.slug.trim() || null },
			role: 'owner',
		},
	}
}

async function loadBackgroundMcpUser(
	db: D1Database,
	userId: string,
): Promise<BackgroundMcpUser> {
	const { user, org } = await readBackgroundOwnerRows(db, userId)
	if (!user) {
		return backgroundTeamOrgUser(userId, org)
	}
	if (user.deleting_at || user.deleted_at) {
		throw backgroundMcpUserNotFound(userId)
	}
	if (user.suspended_at) {
		throw new AccountSuspendedError()
	}
	const profileDisplayName = user.display_name?.trim()

	// Package jobs filter the capability registry by role.
	// Omitting roles hides admin_* tools as "not found" even for admin owners.
	let roles: McpUserContext['roles'] = []
	let permissions: McpUserContext['permissions'] = []
	try {
		;({ roles, permissions } = await getUserRolesAndPermissions(db, user.id))
	} catch (error) {
		if (!isMissingRbacTableError(error)) {
			console.error('Failed to load roles for background MCP user:', error)
		}
	}
	// Some test / pre-RBAC schemas have roles + user_roles but no permission
	// tables; still surface role membership for capability filtering.
	if ((roles?.length ?? 0) === 0) {
		try {
			const roleResult = await db
				.prepare(
					`SELECT DISTINCT r.name AS role_name
					 FROM user_roles ur
					 INNER JOIN roles r ON r.id = ur.role_id
					 WHERE ur.user_id = ?`,
				)
				.bind(user.id)
				.all<{ role_name: string }>()
			roles = (roleResult.results ?? [])
				.map((row) => row.role_name)
				.filter(
					(name): name is 'user' | 'admin' =>
						name === 'user' || name === 'admin',
				)
				.sort()
		} catch (error) {
			if (!isMissingRbacTableError(error)) {
				console.error(
					'Failed to load role names for background MCP user:',
					error,
				)
			}
		}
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
}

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
export async function resolveBackgroundMcpUser(
	db: D1Database,
	userId: string,
): Promise<BackgroundMcpUser> {
	return await backgroundMcpUserCaches.for(db).getOrCreate({
		cacheKey: userId,
		create: () => loadBackgroundMcpUser(db, userId),
	})
}
