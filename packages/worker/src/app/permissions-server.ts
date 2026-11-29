import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	readAuthenticatedAppUser,
	type AuthenticatedAppUser,
	type ReadAuthenticatedAppUserOptions,
} from '#app/authenticated-user.ts'
import { redirectToLoginWhenUnauthenticated } from '#app/auth-redirect.ts'
import {
	type PermissionString,
	type RoleName,
	userHasPermission,
	userHasRole,
} from '#universal/permissions.ts'
import { wantsJson } from '#worker/utils.ts'

export {
	assignUserRole,
	getUserRolesAndPermissions,
	removeAdminRolePreservingLastAdmin,
	removeUserRole,
} from '#worker/identity/permissions-db.ts'

function unauthorizedResponse(request: Request) {
	if (wantsJson(request)) {
		return new Response(JSON.stringify({ ok: false, error: 'Forbidden.' }), {
			status: 403,
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': 'no-store',
			},
		})
	}
	return new Response('Forbidden', { status: 403 })
}

const unauthenticatedResponse = Effect.fn(
	'permissions-server.unauthenticatedResponse',
)(function* (request: Request, env: Env) {
	if (wantsJson(request)) {
		return new Response(JSON.stringify({ ok: false, error: 'Unauthorized.' }), {
			status: 401,
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': 'no-store',
			},
		})
	}
	return yield* legacy('auth-redirect.redirectToLoginWhenUnauthenticated', () =>
		redirectToLoginWhenUnauthenticated(request, env),
	)
})

const requireAuthorizedUser = Effect.fn(
	'permissions-server.requireAuthorizedUser',
)(function* (
	request: Request,
	env: Env,
	check: (user: AuthenticatedAppUser) => boolean,
	options?: ReadAuthenticatedAppUserOptions,
): Effect.fn.Return<AuthenticatedAppUser, unknown> {
	const user = yield* legacy(
		'authenticated-user.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env, options),
	)
	if (!user) {
		return yield* Effect.fail(yield* unauthenticatedResponse(request, env))
	}
	if (!check(user)) {
		return yield* Effect.fail(unauthorizedResponse(request))
	}
	return user
})

export const requireUserWithPermission = Effect.fn(
	'permissions-server.requireUserWithPermission',
)(function* (
	request: Request,
	env: Env,
	permission: PermissionString,
): Effect.fn.Return<AuthenticatedAppUser, unknown> {
	return yield* requireAuthorizedUser(request, env, (user) =>
		userHasPermission(user, permission),
	)
})

export const requireUserWithRole = Effect.fn(
	'permissions-server.requireUserWithRole',
)(function* (
	request: Request,
	env: Env,
	role: RoleName,
	options?: ReadAuthenticatedAppUserOptions,
): Effect.fn.Return<AuthenticatedAppUser, unknown> {
	return yield* requireAuthorizedUser(
		request,
		env,
		(user) => userHasRole(user, role),
		options,
	)
})
