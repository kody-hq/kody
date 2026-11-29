// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { redirect } from '@tanstack/react-router'

/** Only the matched admin index redirects, after checking the current principal. */
export const loadAdminIndex = createServerFn({ method: 'GET' })
	.validator(
		z.object({ returnTo: z.string().regex(/^\/admin\/?(?:\?[^#\\]*)?$/) }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { readAdminPageContext } = yield* loadServerModule(
					'./admin-page-context.ts',
					() => import('./admin-page-context.ts'),
				)
				const { user } = yield* readAdminPageContext(data.returnTo)
				if (!user) return { forbidden: true as const }
				return yield* Effect.fail(
					redirect({ to: '/admin/users', statusCode: 302 }),
				)
			}),
		),
	)
