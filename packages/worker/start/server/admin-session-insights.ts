// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { sessionStuckKinds } from '#universal/session-analytics.ts'

const href = '/admin/insights/sessions'

export const loadAdminSessionInsights = createServerFn({
	method: 'GET',
}).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [{ loadAdminSessionInsights }, { loadDocumentHead }] =
				yield* Effect.all(
					[
						loadServerModule(
							'../../src/session-analytics/insights.ts',
							() => import('../../src/session-analytics/insights.ts'),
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
			const { bindings, user } = yield* readAdminPageContext(href)
			const head = loadDocumentHead('adminSessionInsights', href)
			if (!user) return { forbidden: true as const, head }
			return {
				forbidden: false as const,
				payload: yield* Effect.gen(function* () {
					const effectValue1 = yield* Clock.currentTimeMillis
					return yield* legacy('loadAdminSessionInsights', () =>
						loadAdminSessionInsights(bindings.APP_DB, new Date(effectValue1)),
					)
				}),
				head,
			}
		}),
	),
)

export const markAdminSessionPatternFixed = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			categoryId: z.string().min(1),
			stuckKind: z.enum(sessionStuckKinds),
			stuckTool: z.string().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { markAdminSessionPatternFixed } = yield* loadServerModule(
					'../../src/admin/session-insights-operations.ts',
					() => import('../../src/admin/session-insights-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('markAdminSessionPatternFixed', () =>
							markAdminSessionPatternFixed({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const retireAdminSessionCategory = createServerFn({ method: 'POST' })
	.validator(z.object({ categoryId: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { retireAdminSessionCategory } = yield* loadServerModule(
					'../../src/admin/session-insights-operations.ts',
					() => import('../../src/admin/session-insights-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('retireAdminSessionCategory', () =>
							retireAdminSessionCategory({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)
