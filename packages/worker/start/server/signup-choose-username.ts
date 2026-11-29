// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const loadSignupChooseUsernamePage = createServerFn({
	method: 'GET',
})
	.validator((input: { redirectTo?: string | null } | undefined) => {
		if (
			input != null &&
			(typeof input !== 'object' ||
				(input.redirectTo != null && typeof input.redirectTo !== 'string'))
		)
			throw new Error('Invalid auth return destination')
		return { redirectTo: input?.redirectTo ?? null }
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest, setResponseHeader },
					{ getEnv },
					{ setAuthSessionSecret },
					{ setOauthPendingSignupSecret },
					{ loadOauthPendingSignupPage },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/oauth-pending-signup.ts',
							() => import('../../src/app/oauth-pending-signup.ts'),
						),
						loadServerModule(
							'../../src/identity/oauth-pending-signup-operations.ts',
							() =>
								import('../../src/identity/oauth-pending-signup-operations.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const appEnv = getEnv(env)
				setAuthSessionSecret(appEnv.COOKIE_SECRET)
				setOauthPendingSignupSecret(appEnv.COOKIE_SECRET)
				const result = yield* legacy('loadOauthPendingSignupPage', () =>
					loadOauthPendingSignupPage({
						env: appEnv,
						request: getRequest(),
						fallbackRedirectTo: data.redirectTo,
					}),
				)
				if (!result.ok) {
					if ('clearCookie' in result && result.clearCookie) {
						setResponseHeader('Set-Cookie', result.clearCookie)
					}
					return yield* Effect.fail(
						redirect({
							href: result.redirectTo,
							statusCode: 302,
						}),
					)
				}
				setResponseHeader('Cache-Control', 'private, no-store')
				return {
					csrf: result.csrf,
					suggestedUsername: result.suggestedUsername,
					email: result.email,
					provider: result.provider,
					providerUsername: result.providerUsername,
					displayName: result.displayName,
					redirectTo: result.redirectTo,
				}
			}),
		),
	)
