// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'

export const loadAdminProviderMarks = createServerFn({ method: 'GET' }).handler(
	() =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadAdminProviderMarksData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/admin-provider-marks-data.ts',
								() => import('../../src/app/admin-provider-marks-data.ts'),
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
					'/admin/provider-marks',
				)
				if (!user) {
					return {
						forbidden: true as const,
						head: loadDocumentHead(
							'adminProviderMarks',
							'/admin/provider-marks',
						),
					}
				}
				return {
					forbidden: false as const,
					payload: yield* legacy('loadAdminProviderMarksData', () =>
						loadAdminProviderMarksData(bindings),
					),
					head: loadDocumentHead('adminProviderMarks', '/admin/provider-marks'),
				}
			}),
		),
)
