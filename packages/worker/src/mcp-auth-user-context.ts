import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	personIdFromStored,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import {
	getUserRolesAndPermissions,
	parseUserRolesAndPermissionRows,
	userRolesAndPermissionsByStableIdStatement,
	type PermissionRow,
} from '#worker/identity/permissions-db.ts'
import {
	evictMcpAuthCache,
	mcpAuthCacheEntryMatches,
	orgEpochFromRow,
	orgEpochStatement,
	readMcpAuthCache,
	writeMcpAuthCache,
	type OrgEpochRow,
} from '#worker/mcp-auth-cache.ts'
import { readOrgIdFromGrantProps } from '#worker/orgs/oauth-grant.ts'
import {
	aliasedGuestGrantProps,
	readGuestAlias,
} from '#worker/guest/guest-accounts.ts'
import {
	displayNameFromEmail,
	getUsernameFormatValidationError,
} from '#worker/identity/username.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	planOrgBindingFromGrantProps,
	type OrgBindingPlan,
} from '#worker/orgs/grant-binding.ts'
import type { OrgBinding } from '#worker/orgs/repo.ts'

type McpOAuthGrantProps = {
	userId?: unknown
	email?: unknown
	username?: unknown
	displayName?: unknown
} | null

type GrantUserRow = {
	id: number
	email: string
	username: string | null
	display_name: string | null
	stable_user_id: string
	personal_org_id: string | null
	deleting_at: string | null
	email_verified_at: string | null
	suspended_at: string | null
	password_changed_at: string | null
	guest_expires_at: string | null
}

export type McpAuthUserContext = {
	user: McpUserContext
	emailVerified: boolean
	suspended: boolean
	passwordChangedAt: string | null
	/** End of full access when this person is a guest; null otherwise. */
	guestExpiresAt: string | null
}

function buildBaseUserFromGrant(
	grantProps: NonNullable<McpOAuthGrantProps>,
	userId: PersonId,
): McpUserContext {
	const email =
		typeof grantProps.email === 'string' ? grantProps.email.trim() : ''
	const displayName =
		typeof grantProps.displayName === 'string'
			? grantProps.displayName
			: email
				? displayNameFromEmail(email)
				: 'user'

	return {
		userId,
		email,
		displayName,
		...(typeof grantProps.username === 'string'
			? { username: grantProps.username }
			: {}),
	}
}

/**
 * Build the MCP caller user context from OAuth grant props.
 *
 * Account identity and RBAC always resolve through the grant's stable
 * `userId` (`users.stable_user_id`). D1 lookup failures fail closed; grant
 * profile fields only fill missing values after the authoritative row resolves.
 */
export function personIdFromGrantProps(
	grantProps: McpOAuthGrantProps,
): PersonId | null {
	if (!grantProps || typeof grantProps.userId !== 'string') {
		return null
	}
	const trimmedUserId = grantProps.userId.trim()
	if (!trimmedUserId) return null
	return personIdFromStored(trimmedUserId)
}

function grantUserStatement(env: Env, userId: PersonId) {
	return env.APP_DB.prepare(
		`SELECT id, email, username, display_name, stable_user_id,
			personal_org_id, deleting_at, email_verified_at, suspended_at,
			password_changed_at, guest_expires_at
		 FROM users
		 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
	).bind(userId)
}

const contextFromGrantUserRow = Effect.fn(
	'mcp-auth-user-context.contextFromGrantUserRow',
)(function* (input: {
	env: Env
	grantProps: NonNullable<McpOAuthGrantProps>
	userId: PersonId
	row: GrantUserRow | null
}): Effect.fn.Return<McpAuthUserContext | null, unknown> {
	const { row } = input
	if (!row || row.deleting_at) return null
	const { roles, permissions } = yield* getUserRolesAndPermissions(
		input.env.APP_DB,
		row.id,
	)
	return contextFromGrantUserRowAndRoles({ ...input, row, roles, permissions })
})

function contextFromGrantUserRowAndRoles(input: {
	grantProps: NonNullable<McpOAuthGrantProps>
	userId: PersonId
	row: GrantUserRow
	roles: NonNullable<McpUserContext['roles']>
	permissions: NonNullable<McpUserContext['permissions']>
}): McpAuthUserContext {
	const { row, userId, roles, permissions } = input
	const baseUser = buildBaseUserFromGrant(input.grantProps, userId)

	const email = row.email.trim().toLowerCase()
	const usernameCandidate = row.username?.trim() ?? ''
	const username =
		usernameCandidate && !getUsernameFormatValidationError(usernameCandidate)
			? usernameCandidate
			: undefined
	const displayName =
		row.display_name?.trim() ||
		username ||
		(email ? displayNameFromEmail(email) : baseUser.displayName)

	return {
		user: {
			userId,
			email,
			displayName,
			personalOrgId: personalOrgIdFromUserRow({
				personal_org_id: row.personal_org_id,
				stable_user_id: row.stable_user_id,
			}),
			...(username ? { username } : {}),
			...(row.guest_expires_at ? { guestExpiresAt: row.guest_expires_at } : {}),
			roles,
			permissions,
		},
		emailVerified: Boolean(row.email_verified_at),
		suspended: Boolean(row.suspended_at),
		passwordChangedAt: row.password_changed_at ?? null,
		guestExpiresAt: row.guest_expires_at ?? null,
	}
}

export const buildMcpUserContextFromGrantProps = Effect.fn(
	'mcp-auth-user-context.buildMcpUserContextFromGrantProps',
)(function* (
	env: Env,
	grantProps: McpOAuthGrantProps,
): Effect.fn.Return<McpAuthUserContext | null, unknown> {
	if (!grantProps) return null
	const userId = personIdFromGrantProps(grantProps)
	if (!userId) return null

	// Fail closed on transient D1 errors so a deleting or reassigned account can
	// never continue through stale OAuth grant metadata.
	const result1 = yield* Effect.gen(function* () {
		const row = yield* d1(
			'mcp-auth-user-context.buildMcpUserContextFromGrantProps.first',
			() => grantUserStatement(env, userId).first<GrantUserRow>(),
		).pipe(Effect.mapError(outboundCause))
		return {
			value: yield* contextFromGrantUserRow({ env, grantProps, userId, row }),
		} as const
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						console.error('Failed to load MCP auth user context:', error)
						return yield* Effect.fail(error)
					}),
		),
	)
	return result1.value
})

/**
 * {@link buildMcpUserContextFromGrantProps} plus the grant's org binding, read
 * in one D1 batch. A batch is a single transaction, so the user row every auth
 * gate checks and the membership row that decides the org role come from the
 * same snapshot: the overlap can never surface a membership that is older than
 * the identity it is paired with. `orgBinding` is null when the person is not
 * bound to the grant's org (or has no live personal-org membership).
 */
export const buildMcpUserContextWithOrgBindingFromGrantProps = Effect.fn(
	'mcp-auth-user-context.buildMcpUserContextWithOrgBindingFromGrantProps',
)(function* (
	env: Env,
	grantProps: McpOAuthGrantProps,
): Effect.fn.Return<
	{
		context: McpAuthUserContext
		orgBinding: OrgBinding | null
	} | null,
	unknown
> {
	if (!grantProps) return null
	const userId = personIdFromGrantProps(grantProps)
	if (!userId) return null

	// Fail closed on transient D1 errors, same as the context-only loader.
	const result3 = yield* Effect.gen(function* () {
		const plan: OrgBindingPlan = planOrgBindingFromGrantProps({
			db: env.APP_DB,
			personId: userId,
			grantProps,
		})
		const [userResult, ...bindingResults] = yield* d1(
			'mcp-auth-user-context.buildMcpUserContextWithOrgBindingFromGrantProps.batch',
			() =>
				env.APP_DB.batch([grantUserStatement(env, userId), ...plan.statements]),
		).pipe(Effect.mapError(outboundCause))
		const row = (userResult?.results[0] ?? null) as GrantUserRow | null
		const context = yield* contextFromGrantUserRow({
			env,
			grantProps,
			userId,
			row,
		})
		if (!context) return { value: null } as const
		const orgBinding = plan.resolve(
			bindingResults.map((result) => result.results[0] ?? null),
		)
		return { value: { context, orgBinding } } as const
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.gen(function* () {
						const error = Cause.squash(cause4)
						console.error('Failed to load MCP auth user context:', error)
						return yield* Effect.fail(error)
					}),
		),
	)
	return result3.value
})

type McpAuthContextWithBinding = {
	context: McpAuthUserContext
	orgBinding: OrgBinding | null
}

function firstRow<T>(result: D1Result<unknown> | undefined): T | null {
	return (result?.results[0] ?? null) as T | null
}

function isMissingOrgsTableError(error: unknown) {
	return error instanceof Error && /no such table:\s*orgs/i.test(error.message)
}

/**
 * {@link buildMcpUserContextWithOrgBindingFromGrantProps} with the per-isolate
 * cache from mcp-auth-cache.ts in front of the roles and org-binding reads.
 *
 * Every call still reads the user row fresh (identity and every fail-closed
 * flag) together with the personal and bound orgs' `access_epoch` in one D1
 * transaction. When a cache entry for `accessToken` matches those epochs the
 * roles and binding come from the entry (one round trip); otherwise the roles
 * and binding statements run in that same transaction and the result is
 * stored (still one round trip, one more than a hit only when a stale entry
 * had to be discarded).
 */
export const buildMcpAuthContextCached = Effect.fn(
	'mcp-auth-user-context.buildMcpAuthContextCached',
)(function* (
	env: Env,
	input: { grantProps: McpOAuthGrantProps; accessToken: string | null },
): Effect.fn.Return<McpAuthContextWithBinding | null, unknown> {
	const direct = yield* buildMcpAuthContextCachedForGrant(env, input)
	if (direct || !input.grantProps) return direct
	// A guest merged into an existing account keeps its grants: they resolve
	// to the claiming person and that person's personal org.
	const guestPersonId = personIdFromGrantProps(input.grantProps)
	if (!guestPersonId) return null
	const alias = yield* legacy(
		'mcp-auth-user-context.buildMcpAuthContextCached.readGuestAlias',
		() => readGuestAlias(env.APP_DB, guestPersonId),
	)
	if (!alias) return null
	return yield* buildMcpAuthContextCachedForGrant(env, {
		accessToken: input.accessToken,
		grantProps: aliasedGuestGrantProps(input.grantProps, alias),
	})
})

const buildMcpAuthContextCachedForGrant = Effect.fn(
	'mcp-auth-user-context.buildMcpAuthContextCachedForGrant',
)(function* (
	env: Env,
	input: { grantProps: McpOAuthGrantProps; accessToken: string | null },
): Effect.fn.Return<McpAuthContextWithBinding | null, unknown> {
	const { grantProps, accessToken } = input
	if (!grantProps) return null
	const userId = personIdFromGrantProps(grantProps)
	if (!userId) return null
	const db = env.APP_DB
	const boundOrgId = readOrgIdFromGrantProps(grantProps)
	if (!boundOrgId) return null
	const readEpochs = (results: Array<D1Result<unknown>>) => {
		const personalOrg = firstRow<OrgEpochRow>(results[0])
		const boundOrg =
			boundOrgId === userId ? personalOrg : firstRow<OrgEpochRow>(results[1])
		return { personalOrg, boundOrg }
	}

	const cached = accessToken ? readMcpAuthCache(accessToken) : null
	const result5 = yield* Effect.gen(function* () {
		const epochStatements = [
			orgEpochStatement(db, userId),
			...(boundOrgId === userId ? [] : [orgEpochStatement(db, boundOrgId)]),
		]
		if (cached && cached.boundOrgId === boundOrgId) {
			const [userResult, ...epochResults] = yield* d1(
				'mcp-auth-user-context.buildMcpAuthContextCachedForGrant.batch',
				() => db.batch([grantUserStatement(env, userId), ...epochStatements]),
			).pipe(Effect.mapError(outboundCause))
			const row = firstRow<GrantUserRow>(userResult)
			if (!row || row.deleting_at) {
				evictMcpAuthCache(accessToken)
				return { value: null } as const
			}
			const { personalOrg, boundOrg } = readEpochs(epochResults)
			if (
				mcpAuthCacheEntryMatches({
					entry: cached,
					userRowId: row.id,
					boundOrgId,
					personalOrg,
					boundOrg,
				})
			) {
				return {
					value: {
						context: contextFromGrantUserRowAndRoles({
							grantProps,
							userId,
							row,
							roles: cached.roles,
							permissions: cached.permissions,
						}),
						orgBinding: cached.orgBinding,
					},
				} as const
			}
			evictMcpAuthCache(accessToken)
		}

		const plan: OrgBindingPlan = planOrgBindingFromGrantProps({
			db,
			personId: userId,
			grantProps,
		})
		const [userResult, ...rest] = yield* d1(
			'mcp-auth-user-context.buildMcpAuthContextCachedForGrant.batch',
			() =>
				db.batch([
					grantUserStatement(env, userId),
					...epochStatements,
					...plan.statements,
					userRolesAndPermissionsByStableIdStatement(db, userId),
				]),
		).pipe(Effect.mapError(outboundCause))
		const row = firstRow<GrantUserRow>(userResult)
		if (!row || row.deleting_at) return { value: null } as const
		const epochResults = rest.slice(0, epochStatements.length)
		const bindingResults = rest.slice(
			epochStatements.length,
			epochStatements.length + plan.statements.length,
		)
		const rolesResult = rest[rest.length - 1]
		const { roles, permissions } = parseUserRolesAndPermissionRows(
			(rolesResult?.results ?? []) as Array<PermissionRow>,
		)
		const orgBinding = plan.resolve(
			bindingResults.map((result) => result.results[0] ?? null),
		)
		const context = contextFromGrantUserRowAndRoles({
			grantProps,
			userId,
			row,
			roles,
			permissions,
		})
		const { personalOrg, boundOrg } = readEpochs(epochResults)
		const personalOrgEpoch = orgEpochFromRow(personalOrg)
		const boundOrgEpoch = orgEpochFromRow(boundOrg)
		if (accessToken && personalOrgEpoch !== null && boundOrgEpoch !== null) {
			writeMcpAuthCache(accessToken, {
				userRowId: row.id,
				personalOrgEpoch,
				boundOrgId,
				boundOrgEpoch,
				roles,
				permissions,
				orgBinding,
			})
		}
		return { value: { context, orgBinding } } as const
	}).pipe(
		Effect.catchCause((cause6) =>
			Cause.hasInterrupts(cause6)
				? Effect.failCause(cause6)
				: Effect.gen(function* () {
						const error = Cause.squash(cause6)
						if (isMissingOrgsTableError(error)) {
							// Pre-Teams test databases have no orgs table and nothing to key a
							// cache on; serve them the uncached read.
							return {
								value: yield* buildMcpUserContextWithOrgBindingFromGrantProps(
									env,
									grantProps,
								),
							} as const
						}
						console.error('Failed to load MCP auth user context:', error)
						return yield* Effect.fail(error)
					}),
		),
	)
	return result5.value
})

/**
 * Grant props for authentication: a merged guest's grant (its users row is
 * gone) is rebound to the person it was claimed into.
 */
export const resolveGuestAliasedGrantProps = Effect.fn(
	'mcp-auth-user-context.resolveGuestAliasedGrantProps',
)(function* <T extends Record<string, unknown>>(
	env: Env,
	grantProps: T,
): Effect.fn.Return<T, unknown> {
	const personId = personIdFromGrantProps(grantProps)
	if (!personId) return grantProps
	const row = yield* d1(
		'mcp-auth-user-context.resolveGuestAliasedGrantProps.first',
		() =>
			env.APP_DB.prepare(
				`SELECT 1 AS present FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
			)
				.bind(personId)
				.first<{ present: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (row) return grantProps
	const alias = yield* legacy(
		'mcp-auth-user-context.resolveGuestAliasedGrantProps.readGuestAlias',
		() => readGuestAlias(env.APP_DB, personId),
	)
	return alias ? aliasedGuestGrantProps(grantProps, alias) : grantProps
})
