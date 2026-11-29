import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Per-request auth deduplication.
 *
 * `loadSessionInfo` and `readAuthenticatedAppUser` share one D1 user + roles
 * lookup per HTTP request (a single `batch`). Feature flags are **not**
 * fetched here: MCP, package-app, and JSON API callers do not need them.
 * HTML app renders opt in with `prefetchFeatureFlags` so `loadSessionInfo`
 * can await an already-in-flight promise. We intentionally do **not** cache
 * auth across requests keyed by session id: logout and role changes would
 * require cross-isolate invalidation that we cannot prove correct without
 * session revocation hooks on every auth mutation path.
 */

import * as Sentry from '@sentry/cloudflare'
import {
	destroyAuthCookie,
	getAuthSessionExpiresAtMs,
	isAuthSessionExpired,
	isSecureRequest,
	readParsedAuthSession,
	type ParsedAuthSession,
} from '#app/auth-session.ts'
import { createDb, usersTable } from '#worker/db.ts'
import {
	parseUserRolesAndPermissionRows,
	type PermissionRow,
} from '#worker/identity/permissions-db.ts'
import {
	resolveDisplayName,
	resolveStoredDisplayName,
} from '#worker/identity/username.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import {
	parseEmailVerificationDelivery,
	type EmailVerificationDelivery,
} from '#universal/email-verification-delivery.ts'
import type { PermissionString, RoleName } from '#universal/permissions.ts'

type AuthUserRow = {
	id: number
	email: string
	username: string
	display_name?: string | null
	avatar_key?: string | null
	email_verified_at?: string | null
	email_verification_delivery_status?: string | null
	email_verification_delivery_class?: string | null
	email_verification_delivery_at?: string | null
	deleting_at?: string | null
	deleted_at?: string | null
	suspended_at?: string | null
	password_changed_at?: string | null
	stable_user_id: string | null
	personal_org_id?: string | null
}

type ResolvedAuthUser = {
	userId: number
	email: string
	emailVerified: boolean
	emailVerificationDelivery: EmailVerificationDelivery | null
	username: string
	avatarKey: string | null
	displayName: string
	accountDeleting: boolean
	accountSuspended: boolean
	roles: Array<RoleName>
	permissions: Array<PermissionString>
	mcpUser: McpUserContext
	artifactOwnerIds: Array<string>
}

export type ResolvedRequestAuth = {
	sessionUserId: string | null
	setCookie?: string | undefined
	user: ResolvedAuthUser | null
	/** Absolute expiry (ms) of the accepted `kody_session`; set with `user`. */
	sessionExpiresAt?: number
}

const requestAuthStore = new WeakMap<
	Request,
	Effect.Effect<ResolvedRequestAuth, unknown>
>()

// Soft-deleted people must not resolve as authenticated (same live filter as
// MCP/token auth). A leftover session cookie is destroyed below when the row
// is missing or tombstoned.
const authUserLookupSql = `select * from "users" where ("stable_user_id" = ?)${andLiveDeletedAtSql()}`
const authRolesLookupSql = `SELECT DISTINCT r.name AS role_name, p.action, p.entity, p.access
			 FROM user_roles ur
			 INNER JOIN roles r ON r.id = ur.role_id
			 INNER JOIN users u ON u.id = ur.user_id
			 LEFT JOIN role_permissions rp ON rp.role_id = r.id
			 LEFT JOIN permissions p ON p.id = rp.permission_id
			 WHERE u.stable_user_id = ?${andLiveDeletedAtSql('u')}`

function d1ResultRows<T>(result: D1Result<T> | undefined): Array<T> {
	return result?.results ?? []
}

const loadUserAndRoles = Effect.fn('request-auth-cache.loadUserAndRoles')(
	function* (
		env: Env,
		stableUserId: string,
	): Effect.fn.Return<
		{
			userRecord: AuthUserRow | null
			roles: Array<RoleName>
			permissions: Array<PermissionString>
		},
		unknown
	> {
		return yield* Effect.gen(function* () {
			const [userResult, rolesResult] = yield* d1(
				'request-auth-cache.loadUserAndRoles.batch',
				() =>
					env.APP_DB.batch([
						env.APP_DB.prepare(authUserLookupSql).bind(stableUserId),
						env.APP_DB.prepare(authRolesLookupSql).bind(stableUserId),
					]),
			).pipe(Effect.mapError(outboundCause))
			const userRecord =
				d1ResultRows<AuthUserRow>(userResult as D1Result<AuthUserRow>)[0] ??
				null
			let roles: Array<RoleName> = []
			let permissions: Array<PermissionString> = []
			yield* Effect.sync(() => {
				;({ roles, permissions } = parseUserRolesAndPermissionRows(
					d1ResultRows<PermissionRow>(rolesResult as D1Result<PermissionRow>),
				))
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						const error = Cause.squash(cause)
						console.error('Failed to load roles for authenticated user:', error)
					}),
				),
			)
			return { userRecord, roles, permissions }
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					const error = Cause.squash(cause)
					console.error('Failed to load roles for authenticated user:', error)
					const db = createDb(env.APP_DB)
					const userRecord = (yield* d1(
						'request-auth-cache.loadUserAndRoles.findOne',
						() =>
							db.findOne(usersTable, {
								where: { stable_user_id: stableUserId },
							}),
					).pipe(Effect.mapError(outboundCause))) as AuthUserRow | null
					// findOne is unfiltered; refuse soft-deleted people the same way the
					// primary live SQL path does when the batch lookup fails.
					if (userRecord?.deleted_at) {
						return { userRecord: null, roles: [], permissions: [] }
					}
					return {
						userRecord,
						roles: [],
						permissions: [],
					}
				}),
			),
		)
	},
)

const resolveRequestAuth = Effect.fn('request-auth-cache.resolveRequestAuth')(
	function* (
		request: Request,
		env: Env,
	): Effect.fn.Return<ResolvedRequestAuth, unknown> {
		const parsedSession = yield* legacy(
			'auth-session.readParsedAuthSession',
			() => readParsedAuthSession(request),
		)
		if (!parsedSession) {
			return {
				sessionUserId: null,
				setCookie: undefined,
				user: null,
			}
		}
		const { session, issuedAt, setCookie } = parsedSession

		if (
			isAuthSessionExpired({
				issuedAt,
				rememberMe: session.rememberMe,
			})
		) {
			return {
				sessionUserId: session.stableUserId,
				setCookie: yield* legacy('auth-session.destroyAuthCookie', () =>
					destroyAuthCookie(isSecureRequest(request)),
				),
				user: null,
			}
		}

		const { userRecord, roles, permissions } = yield* loadUserAndRoles(
			env,
			session.stableUserId,
		)

		if (!userRecord || userRecord.deleted_at) {
			return {
				sessionUserId: session.stableUserId,
				setCookie: yield* legacy('auth-session.destroyAuthCookie', () =>
					destroyAuthCookie(isSecureRequest(request)),
				),
				user: null,
			}
		}

		if (
			isSessionInvalidatedByStoredPasswordChange({
				issuedAt,
				storedPasswordChangedAt: userRecord.password_changed_at,
			})
		) {
			return {
				sessionUserId: session.stableUserId,
				setCookie: yield* legacy('auth-session.destroyAuthCookie', () =>
					destroyAuthCookie(isSecureRequest(request)),
				),
				user: null,
			}
		}

		const stableUserId = personIdFromStored(userRecord.stable_user_id)
		const displayName = resolveStoredDisplayName(
			userRecord.display_name,
			resolveDisplayName({
				email: userRecord.email,
				username: userRecord.username,
			}),
		)
		const accountDeleting = Boolean(userRecord.deleting_at)
		const accountSuspended = Boolean(userRecord.suspended_at)

		// Associate uncaught request errors with the signed-in user in Sentry.
		// Id only: sendDefaultPii is false and emails stay out of Sentry. Must
		// never break auth resolution.
		yield* Effect.sync(() => {
			if (Sentry.isInitialized()) Sentry.setUser({ id: stableUserId })
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					// Observability must not affect auth.
				}),
			),
		)

		return {
			sessionUserId: session.stableUserId,
			setCookie: setCookie ?? undefined,
			sessionExpiresAt: getAuthSessionExpiresAtMs({
				rememberMe: session.rememberMe,
				issuedAt,
			}),
			user: {
				userId: userRecord.id,
				email: userRecord.email,
				emailVerified: Boolean(userRecord.email_verified_at),
				emailVerificationDelivery: parseEmailVerificationDelivery({
					status: userRecord.email_verification_delivery_status,
					class: userRecord.email_verification_delivery_class,
					at: userRecord.email_verification_delivery_at,
				}),
				username: userRecord.username,
				avatarKey: userRecord.avatar_key ?? null,
				displayName,
				accountDeleting,
				accountSuspended,
				roles,
				permissions,
				mcpUser: {
					userId: stableUserId,
					email: userRecord.email,
					username: userRecord.username,
					displayName,
					personalOrgId: personalOrgIdFromUserRow({
						personal_org_id: userRecord.personal_org_id,
						stable_user_id: userRecord.stable_user_id ?? stableUserId,
					}),
				},
				artifactOwnerIds: [
					personalOrgIdFromUserRow({
						personal_org_id: userRecord.personal_org_id,
						stable_user_id: userRecord.stable_user_id ?? stableUserId,
					}),
				],
			},
		}
	},
)

/**
 * Parse a stored password_changed_at / SQLite-style timestamp to epoch ms.
 * Whole-second timestamps (no fractional seconds) are treated as the end of
 * that second so cookies issued later in the same second cannot survive a
 * reset that only recorded second precision.
 */
export { parsePasswordChangedAtMs } from '#worker/password-change-lockout.ts'

/**
 * True when a session predates the account's stored `password_changed_at`.
 *
 * Every session flavor (browser `kody_session`, package-app `kody_pkg_session`,
 * and MCP access tokens) must share this decision, so a password reset can
 * never revoke one and leave another alive.
 *
 * Fail-closed behavior is scoped to accounts that have a stored timestamp: a
 * value that exists but cannot be parsed invalidates the session, and so does a
 * missing `issuedAt`. An account that has never changed its password keeps
 * sessions with no `issuedAt` for password-change lockout — those cookies still
 * fail the absolute session-lifetime check in `resolveRequestAuth`.
 */
export function isSessionInvalidatedByStoredPasswordChange(input: {
	issuedAt: number | undefined
	storedPasswordChangedAt: string | null | undefined
}): boolean {
	return isCredentialInvalidatedByStoredPasswordChange({
		issuedAtMs: input.issuedAt,
		storedPasswordChangedAt: input.storedPasswordChangedAt,
	})
}

export const loadResolvedRequestAuth = Effect.fn(
	'request-auth-cache.loadResolvedRequestAuth',
)(function* (
	request: Request,
	env: Env,
): Effect.fn.Return<ResolvedRequestAuth, unknown> {
	let pending = requestAuthStore.get(request)
	if (!pending) {
		pending = yield* Effect.cached(resolveRequestAuth(request, env))
		requestAuthStore.set(request, pending)
	}
	return yield* pending
})

/**
 * The parsed `kody_session` only when `resolveRequestAuth` accepts it (not
 * expired, live users row, not revoked by a password change). Use this, not
 * `readParsedAuthSession`, wherever the cookie's identity authorizes an action.
 * A rejected cookie returns `parsed: null` and a `setCookie` that clears it.
 */
export const readLiveAuthSession = Effect.fn(
	'request-auth-cache.readLiveAuthSession',
)(function* (
	request: Request,
	env: Env,
): Effect.fn.Return<
	{ parsed: ParsedAuthSession | null; setCookie: string | null },
	unknown
> {
	const parsed = yield* legacy('auth-session.readParsedAuthSession', () =>
		readParsedAuthSession(request),
	)
	if (!parsed) return { parsed: null, setCookie: null }
	const resolved = yield* loadResolvedRequestAuth(request, env)
	if (!resolved.user) {
		return { parsed: null, setCookie: resolved.setCookie ?? null }
	}
	return { parsed, setCookie: parsed.setCookie }
})

/**
 * Replace this request's cached auth with signed-out + destroy-cookie.
 * Used when a later gate (e.g. missing personal-org membership) refuses a
 * person who still resolved as a live users row — so SSR/login see the same
 * signed-out state and clear the cookie instead of redirect-looping.
 */
export const markResolvedRequestAuthSignedOut = Effect.fn(
	'request-auth-cache.markResolvedRequestAuthSignedOut',
)(function* (request: Request): Effect.fn.Return<ResolvedRequestAuth, unknown> {
	const existing = requestAuthStore.get(request)
	const previous = existing ? yield* existing : undefined
	const signedOut: ResolvedRequestAuth = {
		sessionUserId: previous?.sessionUserId ?? null,
		setCookie: yield* legacy('auth-session.destroyAuthCookie', () =>
			destroyAuthCookie(isSecureRequest(request)),
		),
		user: null,
	}
	requestAuthStore.set(request, Effect.succeed(signedOut))
	return signedOut
})
