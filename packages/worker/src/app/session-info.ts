import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { loadAccountOrganizationSnapshot } from '#app/account-organizations-data.ts'
import { destroyAuthCookie, isSecureRequest } from '#app/auth-session.ts'
import { buildUserAvatarUrl } from '#app/community-public.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import {
	loadRequestFeatureFlags,
	type EvaluatedFeatureFlags,
} from '#app/request-feature-flags-cache.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	readGuestClaimUrl,
	guestEmailDomain,
	guestPhase,
	readGuestAccountByPerson,
} from '#worker/guest/guest-accounts.ts'
import type { EmailVerificationDelivery } from '#universal/email-verification-delivery.ts'
import type { AccountOrganizationSummary } from '#universal/loader-data.ts'
import type { PermissionString, RoleName } from '#universal/permissions.ts'

export type SessionInfo = {
	email: string
	emailVerified: boolean
	emailVerificationDelivery: EmailVerificationDelivery | null
	username: string
	avatarUrl: string | null
	roles: Array<RoleName>
	permissions: Array<PermissionString>
	featureFlags: EvaluatedFeatureFlags
	organizations: Array<AccountOrganizationSummary>
	inviteCount: number
	/** Present only for guest accounts made with Try it out. */
	guest?: SessionGuestInfo | null
}

export type SessionGuestInfo = {
	phase: 'active' | 'hold'
	claimUrl: string
	fullAccessUntil: string
	deleteAt: string
}

export type LoadedSessionResult = {
	session: SessionInfo | null
	setCookie?: string | undefined
}

export const loadSessionInfo = Effect.fn('session-info.loadSessionInfo')(
	function* (
		request: Request,
		env: Env,
		pathname?: string,
	): Effect.fn.Return<LoadedSessionResult, unknown> {
		const resolved = yield* loadResolvedRequestAuth(request, env)
		// Suspended and deleting accounts are signed out in the SSR shell
		// (matching readAuthenticatedAppUser). Soft-deleted people never resolve
		// as `user` (request-auth-cache destroys the cookie). Deleting also clears
		// the cookie so /login does not bounce back to /account.
		if (
			!resolved.user ||
			resolved.user.accountSuspended ||
			resolved.user.accountDeleting
		) {
			return {
				session: null,
				setCookie: resolved.user?.accountDeleting
					? yield* legacy('auth-session.destroyAuthCookie', () =>
							destroyAuthCookie(isSecureRequest(request)),
						)
					: resolved.setCookie,
			}
		}

		const [featureFlags, organizations, guest] = yield* Effect.all(
			[
				loadRequestFeatureFlags(
					request,
					env,
					{
						userId: resolved.user.userId,
						stableUserId: resolved.user.mcpUser.userId,
					},
					pathname,
				),
				legacy(
					'account-organizations-data.loadAccountOrganizationSnapshot',
					() => loadAccountOrganizationSnapshot(env, resolved.user!),
				),
				resolved.user.email.endsWith(`@${guestEmailDomain}`)
					? loadSessionGuestInfo(env, request, resolved.user.mcpUser.userId)
					: Effect.succeed(null),
			],
			{ concurrency: 'unbounded' },
		)

		return {
			session: {
				email: resolved.user.email,
				emailVerified: resolved.user.emailVerified,
				emailVerificationDelivery: resolved.user.emailVerificationDelivery,
				username: resolved.user.username,
				avatarUrl: buildUserAvatarUrl({
					username: resolved.user.username,
					avatarKey: resolved.user.avatarKey,
				}),
				roles: resolved.user.roles,
				permissions: resolved.user.permissions,
				featureFlags,
				organizations: organizations.organizations,
				inviteCount: organizations.inviteCount,
				...(guest ? { guest } : {}),
			},
			setCookie: resolved.setCookie,
		}
	},
)

const loadSessionGuestInfo = Effect.fn('session-info.loadSessionGuestInfo')(
	function* (
		env: Env,
		request: Request,
		personId: string,
	): Effect.fn.Return<SessionGuestInfo | null, unknown> {
		const guest = yield* legacy('guest-accounts.readGuestAccountByPerson', () =>
			readGuestAccountByPerson(env.APP_DB, personId),
		)
		if (!guest || guest.claimedAt) return null
		const claimUrl = yield* legacy('guest-accounts.readGuestClaimUrl', () =>
			readGuestClaimUrl(
				env,
				getAppBaseUrl({ env, requestUrl: request.url }),
				guest,
			),
		)
		if (!claimUrl) return null
		return {
			phase: guestPhase(guest.expiresAt),
			claimUrl,
			fullAccessUntil: guest.expiresAt,
			deleteAt: guest.deleteAt,
		}
	},
)
