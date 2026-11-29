// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'

export const loadAdminFeatureFlags = createServerFn({ method: 'GET' }).handler(
	() =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadAdminFeatureFlagsData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/admin-feature-flags-data.ts',
								() => import('../../src/app/admin-feature-flags-data.ts'),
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
				const { bindings, user } = yield* readAdminPageContext(
					'/admin/feature-flags',
				)
				if (!user) {
					return {
						forbidden: true as const,
						head: loadDocumentHead('adminFeatureFlags', '/admin/feature-flags'),
					}
				}
				return {
					forbidden: false as const,
					payload: yield* legacy('loadAdminFeatureFlagsData', () =>
						loadAdminFeatureFlagsData(bindings),
					),
					head: loadDocumentHead('adminFeatureFlags', '/admin/feature-flags'),
				}
			}),
		),
)
