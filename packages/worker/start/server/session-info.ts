// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
export const readWebsiteSessionInfo = createServerFn({ method: 'GET' }).handler(
	() =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ loadSessionInfo },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/session-info.ts',
							() => import('../../src/app/session-info.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				setResponseHeader('Cache-Control', 'private, no-store')
				const { session, setCookie } = yield* legacy('loadSessionInfo', () =>
					loadSessionInfo(getRequest(), bindings),
				)
				if (setCookie) setResponseHeader('Set-Cookie', setCookie)
				return session
			}),
		),
)
