import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
import { requireUserWithRole } from '#app/permissions-server.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import type { RoleName } from '#universal/permissions.ts'

export const requirePageSession = Effect.fn('page-auth.requirePageSession')(
	function* (request: Request): Effect.fn.Return<Response | null, unknown> {
		const { session } = yield* legacy(
			'auth-session.readAuthSessionResult',
			() => readAuthSessionResult(request),
		)
		if (!session) {
			return redirectToLogin(request)
		}

		return null
	},
)

export const requireAuthenticatedPageUser = Effect.fn(
	'page-auth.requireAuthenticatedPageUser',
)(function* (
	request: Request,
	env: Env,
	options: { redirectTo?: string; resourceRequest?: Request } = {},
): Effect.fn.Return<AuthenticatedAppUser | Response, unknown> {
	const { session } = yield* legacy('auth-session.readAuthSessionResult', () =>
		readAuthSessionResult(request),
	)
	if (!session) {
		return redirectToLogin(request, options)
	}

	const user = yield* legacy(
		'authenticated-user.readAuthenticatedAppUser',
		() =>
			readAuthenticatedAppUser(request, env, {
				prefetchFeatureFlags: true,
				resourceRequest: options.resourceRequest,
			}),
	)
	if (user) {
		return user
	}

	const resolved = yield* loadResolvedRequestAuth(request, env)
	if (resolved.user?.accountDeleting) {
		return redirectToLogin(request, {
			...options,
			setCookie: yield* legacy('auth-session.destroyAuthCookie', () =>
				destroyAuthCookie(isSecureRequest(request)),
			),
		})
	}

	return yield* legacy('auth-redirect.redirectToLoginWhenUnauthenticated', () =>
		redirectToLoginWhenUnauthenticated(request, env, options),
	)
})

export const requirePageUserWithRole = Effect.fn(
	'page-auth.requirePageUserWithRole',
)(function* (
	request: Request,
	env: Env,
	role: RoleName,
): Effect.fn.Return<AuthenticatedAppUser | Response, unknown> {
	return yield* Effect.gen(function* () {
		return yield* requireUserWithRole(request, env, role, {
			prefetchFeatureFlags: true,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				if (error instanceof Response) {
					return error
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
