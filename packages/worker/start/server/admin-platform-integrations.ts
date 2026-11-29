// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const loadAdminPlatformIntegrations = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z
				.string()
				.regex(
					/^\/admin\/platform-integrations(?:\/[^/?#\\]+)?(?:\?[^#\\]*)?$/,
				),
			view: z.enum(['list', 'new', 'detail']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadAdminPlatformIntegrationsData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/admin-platform-integrations-data.ts',
								() =>
									import('../../src/app/admin-platform-integrations-data.ts'),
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
						head: loadDocumentHead(
							data.view === 'new'
								? 'adminPlatformIntegrationNew'
								: data.view === 'detail'
									? 'adminPlatformIntegrationDetail'
									: 'adminPlatformIntegrations',
							data.returnTo,
						),
					}
				}
				const payload = yield* legacy('loadAdminPlatformIntegrationsData', () =>
					loadAdminPlatformIntegrationsData(bindings),
				)
				return {
					forbidden: false as const,
					payload,
					head: loadDocumentHead(
						data.view === 'new'
							? 'adminPlatformIntegrationNew'
							: data.view === 'detail'
								? 'adminPlatformIntegrationDetail'
								: 'adminPlatformIntegrations',
						url.pathname,
						undefined,
						url.search,
					),
				}
			}),
		),
	)
