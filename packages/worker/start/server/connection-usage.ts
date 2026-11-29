// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'

export const loadConnectionUsagePage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadScopedCollection }, { loadAccountConnectionUsageData }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./collection-context.ts',
								() => import('./collection-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/account-connection-usage.ts',
								() =>
									import('../../src/app/handlers/account-connection-usage.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const { bindings: env, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'agents',
					returnTo: routes.orgAgents.href({ orgSlug: data.orgSlug }),
				})
				return yield* legacy('loadAccountConnectionUsageData', () =>
					loadAccountConnectionUsageData({ env, user }),
				)
			}),
		),
	)
