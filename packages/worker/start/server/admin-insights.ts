// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'

export const loadAdminInsights = createServerFn({ method: 'GET' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [{ loadAdminInsightsData }, { loadDocumentHead }] =
				yield* Effect.all(
					[
						loadServerModule(
							'../../src/app/admin-insights-data.ts',
							() => import('../../src/app/admin-insights-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
			const { readAdminPageContext } = yield* loadServerModule(
				'./admin-page-context.ts',
				() => import('./admin-page-context.ts'),
			)
			const { bindings, user } = yield* readAdminPageContext('/admin/insights')
			if (!user) {
				return {
					forbidden: true as const,
					head: loadDocumentHead('adminInsights', '/admin/insights'),
				}
			}
			return {
				forbidden: false as const,
				payload: yield* legacy('loadAdminInsightsData', () =>
					loadAdminInsightsData(bindings),
				),
				head: loadDocumentHead('adminInsights', '/admin/insights'),
			}
		}),
	),
)
