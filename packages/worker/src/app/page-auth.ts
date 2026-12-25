import {
	redirectToLogin,
	redirectToLoginWhenUnauthenticated,
} from '#app/auth-redirect.ts'
import {
	readAuthenticatedAppUser,
	type AuthenticatedAppUser,
} from '#app/authenticated-user.ts'
import {
	destroyAuthCookie,
	isSecureRequest,
	readAuthSessionResult,
} from '#app/auth-session.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'

export async function requirePageSession(
	request: Request,
): Promise<Response | null> {
	const { session } = await readAuthSessionResult(request)
	if (!session) {
		return redirectToLogin(request)
	}

	return null
}

export async function requireAuthenticatedPageUser(
	request: Request,
	env: Env,
	options: {
		redirectTo?: string
		resourceRequest?: Request
		prefetchFeatureFlags?: boolean
		warmOrgSlug?: string
	} = {},
): Promise<AuthenticatedAppUser | Response> {
	const { session } = await readAuthSessionResult(request)
	if (!session) {
		return redirectToLogin(request, options)
	}

	const user = await readAuthenticatedAppUser(request, env, {
		prefetchFeatureFlags: options.prefetchFeatureFlags !== false,
		resourceRequest: options.resourceRequest,
		warmOrgSlug: options.warmOrgSlug,
	})
	if (user) {
		return user
	}

	const resolved = await loadResolvedRequestAuth(request, env)
	if (resolved.user?.accountDeleting) {
		return redirectToLogin(request, {
			...options,
			setCookie: await destroyAuthCookie(isSecureRequest(request)),
		})
	}

	return redirectToLoginWhenUnauthenticated(request, env, options)
}
