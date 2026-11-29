// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
export const loadPackageSessionInsights = createServerFn({ method: 'GET' })
	.validator((input: { username: string; kodyId: string }) => {
		if (
			!input ||
			typeof input.username !== 'string' ||
			typeof input.kodyId !== 'string' ||
			!input.username ||
			!input.kodyId
		)
			throw notFound()
		return { username: input.username, kodyId: input.kodyId }
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest, setResponseHeader },
					{ getEnv },
					{ setAuthSessionSecret },
					{ readPackageSessionInsightsData },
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
							'../../src/app/handlers/package-session-insights.ts',
							() =>
								import('../../src/app/handlers/package-session-insights.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				setResponseHeader('Cache-Control', 'no-store')
				const result = yield* legacy('readPackageSessionInsightsData', () =>
					readPackageSessionInsightsData(getRequest(), data, bindings),
				)
				if (result.status === 401)
					return yield* Effect.fail(redirect({ href: '/login' }))
				if (result.status === 404) return yield* Effect.fail(notFound())
				return result.data
			}),
		),
	)
