// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const loadAdminCommunityReports = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z.string().regex(/^\/admin\/community-reports(?:\?[^#\\]*)?$/),
			status: z.string().nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ readAdminCommunityReportsData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/admin-community-reports-data.ts',
								() => import('../../src/app/admin-community-reports-data.ts'),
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
				const { bindings, url, user } = yield* readAdminPageContext(
					data.returnTo,
				)
				if (!user) {
					return {
						forbidden: true as const,
						head: loadDocumentHead('adminCommunityReports', data.returnTo),
					}
				}
				const payload = yield* legacy('readAdminCommunityReportsData', () =>
					readAdminCommunityReportsData(bindings, data),
				)
				return {
					forbidden: false as const,
					payload,
					head: loadDocumentHead(
						'adminCommunityReports',
						url.pathname,
						undefined,
						url.search,
					),
				}
			}),
		),
	)
