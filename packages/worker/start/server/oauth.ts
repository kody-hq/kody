// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { getStartRequestEnv } from './request-env.ts'

export const loadOAuthPage = createServerFn({ method: 'GET' })
	.validator((search: string) => {
		if (
			typeof search !== 'string' ||
			(search !== '' && !search.startsWith('?'))
		)
			throw new Error('Invalid search')
		return search
	})
	.handler(({ data: search }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ getRequest, setResponseHeader },
					{ loadSessionInfo },
					{ loadOAuthAuthorizeData },
					{ publicAuthProvidersLoaderData },
				] = yield* Effect.all(
					[
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/session-info.ts',
							() => import('../../src/app/session-info.ts'),
						),
						loadServerModule(
							'../../src/oauth-handlers.ts',
							() => import('../../src/oauth-handlers.ts'),
						),
						loadServerModule(
							'../../src/app/public-auth-providers.ts',
							() => import('../../src/app/public-auth-providers.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getStartRequestEnv()
				const request = getRequest()
				const url = new URL(`/oauth/authorize${search}`, request.url)
				const result = yield* legacy('loadOAuthAuthorizeData', () =>
					loadOAuthAuthorizeData(request, bindings, url),
				)
				const { session, setCookie } = yield* legacy('loadSessionInfo', () =>
					loadSessionInfo(request, bindings),
				)
				const cookies = [...result.setCookies, setCookie].filter(
					(cookie): cookie is string => Boolean(cookie),
				)
				if (cookies.length) setResponseHeader('Set-Cookie', cookies)
				return {
					data: result.data,
					session,
					authProviders: publicAuthProvidersLoaderData(bindings),
				}
			}),
		),
	)
