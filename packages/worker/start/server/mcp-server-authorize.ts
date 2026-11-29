// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { redirect } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { orgSectionRestPath } from '#universal/org-section-hrefs.ts'

export const loadMcpServerAuthorizePage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			serverId: z
				.string()
				.min(1)
				.refine(
					(value) => !/[\\/]/.test(value) && value !== '.' && value !== '..',
				),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ setResponseStatus },
					{ loadMcpServerAuthorizeData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/handlers/org-mcp-server-authorize.ts',
							() =>
								import('../../src/app/handlers/org-mcp-server-authorize.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = orgSectionRestPath(
					data.orgSlug,
					'mcp-servers',
					`${data.serverId}/authorize`,
				)
				const { bindings, request } = yield* loadPersonalCollection(pathname)
				const result = yield* legacy('loadMcpServerAuthorizeData', () =>
					loadMcpServerAuthorizeData({
						env: bindings,
						request,
						params: data,
					}),
				)
				if (result.kind === 'signed-out')
					return yield* Effect.fail(
						redirect({
							href: `/login?redirectTo=${encodeURIComponent(pathname)}`,
						}),
					)
				if (result.kind !== 'ready') {
					// Authentication is enforced above using the incoming request, including
					// session-cookie cleanup. The domain repeats authorization independently.
					setResponseStatus(result.kind === 'forbidden' ? 403 : 404)
					return {
						payload: null,
						error: result.title,
						head: loadDocumentHead('orgMcpServers', pathname, {}),
					}
				}
				return {
					payload: result.payload,
					error: null,
					head: loadDocumentHead('orgMcpServers', pathname, {
						mcpServerAuthorize: result.payload,
					}),
				}
			}),
		),
	)
