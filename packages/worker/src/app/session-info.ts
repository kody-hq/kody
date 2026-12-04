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

/** Resolve website identity without loading workspace presentation data. */
export async function loadSessionViewer(request: Request, env: Env) {
	const resolved = await loadResolvedRequestAuth(request, env)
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
			user: null,
			setCookie: resolved.user?.accountDeleting
				? await destroyAuthCookie(isSecureRequest(request))
				: resolved.setCookie,
		}
	}

	return { user: resolved.user, setCookie: resolved.setCookie }
}

export async function loadSessionInfo(
	request: Request,
	env: Env,
	/** Page path when it differs from `request.url`; supplies flag org context. */
	pathname?: string,
	/** The desktop session endpoint includes the invite count in its response. */
	options?: { includeInvites?: boolean },
): Promise<LoadedSessionResult> {
	const resolved = await loadSessionViewer(request, env)
	if (!resolved.user) return { session: null, setCookie: resolved.setCookie }

	const [featureFlags, organizations, guest] = await Promise.all([
		loadRequestFeatureFlags(
			request,
			env,
			{
				userId: resolved.user.userId,
				stableUserId: resolved.user.mcpUser.userId,
			},
			pathname,
		),
		loadAccountOrganizationSnapshot(env, resolved.user, {
			includeInvites: options?.includeInvites === true,
		}),
		resolved.user.email.endsWith(`@${guestEmailDomain}`)
			? loadSessionGuestInfo(env, request, resolved.user.mcpUser.userId)
			: null,
	])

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
}

async function loadSessionGuestInfo(
	env: Env,
	request: Request,
	personId: string,
): Promise<SessionGuestInfo | null> {
	const guest = await readGuestAccountByPerson(env.APP_DB, personId)
	if (!guest || guest.claimedAt) return null
	const claimUrl = await readGuestClaimUrl(
		env,
		getAppBaseUrl({ env, requestUrl: request.url }),
		guest,
	)
	if (!claimUrl) return null
	return {
		phase: guestPhase(guest.expiresAt),
		claimUrl,
		fullAccessUntil: guest.expiresAt,
		deleteAt: guest.deleteAt,
	}
}
