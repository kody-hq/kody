import { setAuthSessionSecret } from '#app/auth-session.ts'
import {
	loadResolvedRequestAuth,
	markResolvedRequestAuthSignedOut,
} from '#app/request-auth-cache.ts'
import { prefetchRequestFeatureFlagsForHtmlPage } from '#app/request-feature-flags-cache.ts'
import type { EmailVerificationDelivery } from '#universal/email-verification-delivery.ts'
import type { PermissionString, RoleName } from '#universal/permissions.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { loadRequestOrgResolution } from '#app/org-request-binding.ts'
import {
	loadOrgBindingForPerson,
	loadOrgBindingForSlug,
	PersonalOrgBindingMissingError,
} from '#worker/orgs/repo.ts'
import { warmReadPerRequest } from '#worker/request-context.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'

export type AuthenticatedAppUser = {
	sessionUserId: string
	userId: number
	username: string
	email: string
	emailVerified: boolean
	emailVerificationDelivery: EmailVerificationDelivery | null
	displayName: string
	roles: Array<RoleName>
	permissions: Array<PermissionString>
	mcpUser: McpUserContext
	artifactOwnerIds: Array<string>
	/** Who is acting, in which org, through this session. */
	request: RequestContext
}

export type ReadAuthenticatedAppUserOptions = {
	prefetchFeatureFlags?: boolean
	/** Bind organization access to this resource while authenticating the original HTTP request. */
	resourceRequest?: Request
	/**
	 * Workspace the caller checks after authentication. Its membership read
	 * starts beside the personal one. It never affects the result here.
	 */
	warmOrgSlug?: string
}

async function readAuthenticatedAppUserInternal(
	request: Request,
	env: Env,
	allowDeleting: boolean,
	prefetchFeatureFlags: boolean,
	resourceRequest: Request = request,
	warmOrgSlug?: string,
) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const resolved = await loadResolvedRequestAuth(request, env)
	if (!resolved.user || !resolved.sessionUserId) return null
	if (resolved.user.accountDeleting && !allowDeleting) return null
	// Suspension is a platform kill switch: no surface honors a suspended
	// session, so every consumer of this helper fails closed.
	if (resolved.user.accountSuspended) return null

	const personId = resolved.user.mcpUser.userId
	if (warmOrgSlug) {
		warmReadPerRequest(() =>
			loadOrgBindingForSlug(env.APP_DB, personId, warmOrgSlug),
		)
	}

	// Every live person must have a personal-org membership. Check that even
	// when the request is bound to a team org, so a broken personal row cannot
	// keep acting on team surfaces. The two reads are independent.
	const [resolution, personalBinding] = await Promise.all([
		loadRequestOrgResolution(resourceRequest, env, personId),
		loadOrgBindingForPerson(env.APP_DB, personId).catch((error: unknown) => {
			// Soft-deleted people (or otherwise missing personal-org
			// membership) must not 500 on every authenticated surface: fail
			// closed as signed out and destroy the cookie so /login does not
			// bounce them back.
			if (error instanceof PersonalOrgBindingMissingError) return null
			throw error
		}),
	])
	if (!personalBinding) {
		await markResolvedRequestAuthSignedOut(request)
		return null
	}
	// Denied resources cannot inherit the personal workspace.
	if (resolution === 'denied') return null
	const orgBinding = resolution === 'personal' ? personalBinding : resolution
	const user = {
		sessionUserId: resolved.sessionUserId,
		userId: resolved.user.userId,
		username: resolved.user.username,
		email: resolved.user.email,
		emailVerified: resolved.user.emailVerified,
		emailVerificationDelivery: resolved.user.emailVerificationDelivery,
		displayName: resolved.user.displayName,
		roles: resolved.user.roles,
		permissions: resolved.user.permissions,
		artifactOwnerIds: resolved.user.artifactOwnerIds,
		mcpUser: resolved.user.mcpUser,
		request: deriveRequestContext({
			user: resolved.user.mcpUser,
			source: { kind: 'session' },
			orgBinding,
		}),
	} satisfies AuthenticatedAppUser
	if (prefetchFeatureFlags) {
		prefetchRequestFeatureFlagsForHtmlPage(resourceRequest, env, {
			userId: user.userId,
			stableUserId: user.mcpUser.userId,
		})
	}
	return user
}

export async function readAuthenticatedAppUser(
	request: Request,
	env: Env,
	options?: ReadAuthenticatedAppUserOptions,
) {
	return await readAuthenticatedAppUserInternal(
		request,
		env,
		false,
		options?.prefetchFeatureFlags === true,
		options?.resourceRequest,
		options?.warmOrgSlug,
	)
}

export async function readAuthenticatedAppUserForDeletion(
	request: Request,
	env: Env,
) {
	return await readAuthenticatedAppUserInternal(request, env, true, false)
}
