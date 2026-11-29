// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'

export const loadDiscord = createServerFn({ method: 'GET' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [
				{ env },
				{ getRequest },
				{ readAuthenticatedAppUser },
				{ loadDiscordPageData },
				{ getEnv },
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
						'../../src/app/authenticated-user.ts',
						() => import('../../src/app/authenticated-user.ts'),
					),
					loadServerModule(
						'../../src/app/discord-page-data.ts',
						() => import('../../src/app/discord-page-data.ts'),
					),
					loadServerModule(
						'../../src/app/env.ts',
						() => import('../../src/app/env.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			const bindings = getEnv(env)
			const user = yield* legacy('readAuthenticatedAppUser', () =>
				readAuthenticatedAppUser(getRequest(), bindings, {
					prefetchFeatureFlags: true,
				}),
			)
			return yield* legacy('loadDiscordPageData', () =>
				loadDiscordPageData({ env: bindings, userId: user?.userId }),
			)
		}),
	),
)
