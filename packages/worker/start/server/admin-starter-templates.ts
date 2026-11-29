// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const headKeys = {
	list: 'adminStarterTemplates',
	new: 'adminStarterTemplateNew',
	detail: 'adminStarterTemplateDetail',
} as const

export const loadAdminStarterTemplates = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z
				.string()
				.regex(/^\/admin\/starter-templates(?:\/[^/?#\\]+)?(?:\?[^#\\]*)?$/),
			view: z.enum(['list', 'new', 'detail']),
			candidatePackage: z.string().max(200).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadAdminStarterTemplatesData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/admin-starter-templates-data.ts',
								() => import('../../src/app/admin-starter-templates-data.ts'),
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
						head: loadDocumentHead(headKeys[data.view], data.returnTo),
					}
				}
				const payload = yield* legacy('loadAdminStarterTemplatesData', () =>
					loadAdminStarterTemplatesData(bindings, {
						candidatePackage:
							data.view === 'new' ? data.candidatePackage : null,
					}),
				)
				return {
					forbidden: false as const,
					payload,
					head: loadDocumentHead(
						headKeys[data.view],
						url.pathname,
						undefined,
						url.search,
					),
				}
			}),
		),
	)
