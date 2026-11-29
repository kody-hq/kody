// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const loadAdminReservedUsernames = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z.string().regex(/^\/admin\/reserved-usernames(?:\?[^#\\]*)?$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadAdminReservedUsernamesData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/admin-reserved-usernames-data.ts',
								() => import('../../src/app/admin-reserved-usernames-data.ts'),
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
						head: loadDocumentHead('adminReservedUsernames', data.returnTo),
					}
				}
				const payload = yield* legacy('loadAdminReservedUsernamesData', () =>
					loadAdminReservedUsernamesData(bindings),
				)
				return {
					forbidden: false as const,
					payload,
					head: loadDocumentHead(
						'adminReservedUsernames',
						url.pathname,
						undefined,
						url.search,
					),
				}
			}),
		),
	)
