// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const loadAuthPage = createServerFn({ method: 'GET' })
	.validator((input: { redirectTo?: string | null }) => {
		if (
			!input ||
			typeof input !== 'object' ||
			(input.redirectTo != null && typeof input.redirectTo !== 'string')
		)
			throw new Error('Invalid auth return destination')
		return { redirectTo: input.redirectTo ?? null }
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest, setResponseHeader },
					{ loadSessionInfo },
					{ normalizeRedirectTo },
					{ getEnabledOauthProviders, oauthProviderDefinitions },
					{ getTurnstileSiteKey },
					{ getEnv },
					{ setAuthSessionSecret },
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
							'../../src/app/session-info.ts',
							() => import('../../src/app/session-info.ts'),
						),
						loadServerModule(
							'../../src/app/auth-redirect.ts',
							() => import('../../src/app/auth-redirect.ts'),
						),
						loadServerModule(
							'../../src/app/oauth-providers.ts',
							() => import('../../src/app/oauth-providers.ts'),
						),
						loadServerModule(
							'../../src/app/public-form-protection.ts',
							() => import('../../src/app/public-form-protection.ts'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const appEnv = getEnv(env)
				setAuthSessionSecret(appEnv.COOKIE_SECRET)
				const { session, setCookie } = yield* legacy('loadSessionInfo', () =>
					loadSessionInfo(getRequest(), appEnv),
				)
				if (setCookie) setResponseHeader('Set-Cookie', setCookie)
				if (session)
					return yield* Effect.fail(
						redirect({
							href: normalizeRedirectTo(data.redirectTo) ?? '/account',
							statusCode: 302,
						}),
					)
				return {
					authConfig: {
						ok: true as const,
						turnstileSiteKey: getTurnstileSiteKey(appEnv),
						providers: getEnabledOauthProviders(appEnv).map((provider) => ({
							id: provider,
							label: oauthProviderDefinitions[provider].label,
						})),
					},
				}
			}),
		),
	)
