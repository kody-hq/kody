// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const loadVerifyPage = createServerFn({ method: 'GET' })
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
					{ env },
					{ getRequest },
					{ getEnv },
					{ readVerifySession, setVerifySessionSecret },
					{ normalizeRedirectTo },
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
							'../../src/app/verify-session.ts',
							() => import('../../src/app/verify-session.ts'),
						),
						loadServerModule(
							'../../universal/safe-redirect.ts',
							() => import('../../universal/safe-redirect.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				setVerifySessionSecret(getEnv(env).COOKIE_SECRET)
				if (
					!(yield* legacy('readVerifySession', () =>
						readVerifySession(getRequest()),
					))
				) {
					const target = normalizeRedirectTo(
						new URLSearchParams(search).get('redirectTo'),
					)
					return yield* Effect.fail(
						redirect({
							href: target
								? `/login?redirectTo=${encodeURIComponent(target)}`
								: '/login',
							statusCode: 302,
						}),
					)
				}
				return null
			}),
		),
	)
