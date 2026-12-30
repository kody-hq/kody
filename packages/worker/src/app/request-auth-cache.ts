import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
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
import { recordServerTiming } from '#worker/request-context.ts'
import {
	destroyAuthCookie,
	type SessionCookieHeader,
	getAuthSessionExpiresAtMs,
	isAuthSessionExpired,
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
	type ParsedAuthSession,
} from '#app/auth-session.ts'
import { rememberDeviceSignOutGroup } from '#app/account-device-cookie.ts'
import { prepareRevokedAuthSessionLookup } from '#app/auth-session-revocation.ts'
import { extendAccountDeviceSessionLink } from '#worker/oauth-device/store.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { readsD1Replica, runOnD1Primary } from '#worker/d1-replica-reads.ts'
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
	last_active_at: string | null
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
	/** The signed cookie still names the account a tab can sign out of. */
	visitEnded?: true
	setCookie?: SessionCookieHeader | undefined
	user: ResolvedAuthUser | null
	/** Absolute expiry (ms) of the accepted `kody_session`; set with `user`. */
	sessionExpiresAt?: number
}

const requestAuthStore = new WeakMap<Request, Promise<ResolvedRequestAuth>>()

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

type SessionRevocation = { activation: number }

type UserAndRoles = {
	userRecord: AuthUserRow | null
	roles: Array<RoleName>
	permissions: Array<PermissionString>
	revocation: SessionRevocation | null
}

async function loadUserAndRoles(
	env: Env,
	stableUserId: string,
	sessionId: string,
	activationId: string,
): Promise<UserAndRoles> {
	const revocationLookup = prepareRevokedAuthSessionLookup(env.APP_DB, {
		personId: stableUserId,
		sessionId,
		activationId,
	})
	// A sign-out writes the primary; a lagging replica would still accept a
	// copied cookie, so on replica reads the revocation check reads the primary.
	// It is awaited outside the batch's fallback: a failed read fails closed
	// instead of discarding the user and role rows.
	const primaryRevocation = readsD1Replica()
		? runOnD1Primary(() => revocationLookup.first<SessionRevocation>())
		: null
	// Awaited below; this only stops an early rejection from going unhandled.
	primaryRevocation?.catch(() => {})
	let loaded: UserAndRoles
	try {
		const [userResult, rolesResult, revokedResult] = await env.APP_DB.batch([
			env.APP_DB.prepare(authUserLookupSql).bind(stableUserId),
			env.APP_DB.prepare(authRolesLookupSql).bind(stableUserId),
			...(primaryRevocation ? [] : [revocationLookup]),
		])
		const userRecord =
			d1ResultRows<AuthUserRow>(userResult as D1Result<AuthUserRow>)[0] ?? null
		const revocation =
			d1ResultRows(
				revokedResult as D1Result<SessionRevocation> | undefined,
			)[0] ?? null
		let roles: Array<RoleName> = []
		let permissions: Array<PermissionString> = []
		try {
			;({ roles, permissions } = parseUserRolesAndPermissionRows(
				d1ResultRows<PermissionRow>(rolesResult as D1Result<PermissionRow>),
			))
		} catch (error) {
			console.error('Failed to load roles for authenticated user:', error)
		}
		loaded = { userRecord, roles, permissions, revocation }
	} catch (error) {
		console.error('Failed to load roles for authenticated user:', error)
		const db = createDb(env.APP_DB)
		const userRecord = (await db.findOne(usersTable, {
			where: { stable_user_id: stableUserId },
		})) as AuthUserRow | null
		// findOne is unfiltered; refuse soft-deleted people the same way the
		// primary live SQL path does when the batch lookup fails.
		if (userRecord?.deleted_at) {
			return {
				userRecord: null,
				roles: [],
				permissions: [],
				revocation: null,
			}
		}
		// Fail closed: if the revocation read throws, the request errors.
		const revoked = await (primaryRevocation ??
			runOnD1Primary(() => revocationLookup.first<SessionRevocation>()))
		return {
			userRecord,
			roles: [],
			permissions: [],
			revocation: revoked,
		}
	}
	if (primaryRevocation) loaded.revocation = await primaryRevocation
	return loaded
}

async function resolveRequestAuth(
	request: Request,
	env: Env,
): Promise<ResolvedRequestAuth> {
	const now = Date.now()
	const parsedSession = await readParsedAuthSession(request, now)
	if (!parsedSession) {
		return {
			sessionUserId: null,
			setCookie: undefined,
			user: null,
		}
	}
	const { session, issuedAt, sessionId, setCookie } = parsedSession

	if (
		!sessionId ||
		isAuthSessionExpired({
			issuedAt,
			rememberMe: session.rememberMe,
		})
	) {
		return {
			sessionUserId: session.stableUserId,
			setCookie: await destroyAuthCookie(request),
			user: null,
		}
	}

	// A dropped switch response can leave the old cookie in the browser.
	// Do not renew it or start new work under an activation that has ended.
	// The account picker checks the family alone and restores a fresh visit.
	const { userRecord, roles, permissions, revocation } = await loadUserAndRoles(
		env,
		session.stableUserId,
		sessionId,
		parsedSession.activationId ?? sessionId,
	)

	// A request sent just before a switch can arrive after its response.
	// Expiring the shared cookie here would delete the new account's sign-in.
	if (revocation?.activation)
		return { sessionUserId: session.stableUserId, visitEnded: true, user: null }
	if (!userRecord || userRecord.deleted_at || revocation) {
		return {
			sessionUserId: session.stableUserId,
			setCookie: await destroyAuthCookie(request),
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
			setCookie: await destroyAuthCookie(request),
			user: null,
		}
	}

	const stableUserId = personIdFromStored(userRecord.stable_user_id)
	let renewal: SessionCookieHeader | undefined = setCookie ?? undefined
	if (
		setCookie &&
		request.headers.get('Cookie')?.includes('kody_account_device_browser')
	) {
		// A held renewal still needs to be revocable after the preceding
		// cookie expires. Extend its link before returning either cookie.
		const browserId = await runOnD1Primary(() =>
			extendAccountDeviceSessionLink(
				env.APP_DB,
				stableUserId,
				sessionId,
				Math.ceil((now + rememberedSessionMaxAgeMs) / 1000),
			),
		)
		if (browserId)
			renewal = [
				setCookie,
				await rememberDeviceSignOutGroup(request, env, browserId),
			]
		else if (isAuthSessionExpired({ issuedAt, rememberMe: session.rememberMe }))
			renewal = undefined
	}
	const displayName = resolveStoredDisplayName(
		userRecord.display_name,
		resolveDisplayName({
			email: userRecord.email,
			username: userRecord.username,
		}),
	)
	const accountDeleting = Boolean(userRecord.deleting_at)
	const accountSuspended = Boolean(userRecord.suspended_at)
	if (
		!accountSuspended &&
		!accountDeleting &&
		userRecord.last_active_at?.slice(0, 10) !==
			new Date(now).toISOString().slice(0, 10)
	) {
		await touchLastActiveAt(env.APP_DB, { stableUserId })
	}

	// Associate uncaught request errors with the signed-in user in Sentry.
	// Id only: sendDefaultPii is false and emails stay out of Sentry. Must
	// never break auth resolution.
	try {
		if (Sentry.isInitialized()) Sentry.setUser({ id: stableUserId })
	} catch {
		// Observability must not affect auth.
	}

	return {
		sessionUserId: session.stableUserId,
		setCookie: renewal,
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
}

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

export function loadResolvedRequestAuth(
	request: Request,
	env: Env,
): Promise<ResolvedRequestAuth> {
	let promise = requestAuthStore.get(request)
	if (!promise) {
		promise = recordServerTiming(
			'auth',
			() => resolveRequestAuth(request, env),
			request,
		)
		requestAuthStore.set(request, promise)
	}
	return promise
}

/**
 * The parsed `kody_session` only when `resolveRequestAuth` accepts it (not
 * expired, live users row, not signed out, not revoked by a password change). Use this, not
 * `readParsedAuthSession`, wherever the cookie's identity authorizes an action.
 * A rejected cookie returns `parsed: null`. A superseded visit never writes a cookie.
 */
export async function readLiveAuthSession(
	request: Request,
	env: Env,
): Promise<{
	parsed: ParsedAuthSession | null
	setCookie: SessionCookieHeader | null
}> {
	const parsed = await readParsedAuthSession(request)
	if (!parsed) return { parsed: null, setCookie: null }
	const resolved = await loadResolvedRequestAuth(request, env)
	if (!resolved.user) {
		return { parsed: null, setCookie: resolved.setCookie ?? null }
	}
	return { parsed, setCookie: resolved.setCookie ?? null }
}

/**
 * Replace this request's cached auth with signed-out + destroy-cookie.
 * Used when a later gate (e.g. missing personal-org membership) refuses a
 * person who still resolved as a live users row — so SSR/login see the same
 * signed-out state and clear the cookie instead of redirect-looping.
 */
export async function markResolvedRequestAuthSignedOut(
	request: Request,
): Promise<ResolvedRequestAuth> {
	const previous = await requestAuthStore.get(request)
	const signedOut: ResolvedRequestAuth = {
		sessionUserId: previous?.sessionUserId ?? null,
		setCookie: await destroyAuthCookie(request),
		user: null,
	}
	requestAuthStore.set(request, Promise.resolve(signedOut))
	return signedOut
}
