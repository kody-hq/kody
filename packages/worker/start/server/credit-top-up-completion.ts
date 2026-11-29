// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'
import { z } from 'zod'

export const completeCreditTopUp = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			sessionId: z.string().trim().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { getRequest, setResponseStatus, setResponseHeader } =
					yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
				if (getRequest().method === 'HEAD') {
					setResponseStatus(405)
					setResponseHeader('Allow', 'GET, POST')
					return yield* Effect.fail(new Error('Method not allowed.'))
				}
				const { loadScopedCollection } = yield* loadServerModule(
					'./collection-context.ts',
					() => import('./collection-context.ts'),
				)
				const search = new URLSearchParams({
					topup: 'success',
					session_id: data.sessionId,
				})
				yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'usage',
					returnTo: `/@${data.orgSlug}/-/usage?${search}#credits`,
				})
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { completeOrgCreditTopUp } = yield* loadServerModule(
					'../../src/app/handlers/org-usage.ts',
					() => import('../../src/app/handlers/org-usage.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							const result = yield* legacy('completeOrgCreditTopUp', () =>
								completeOrgCreditTopUp({ ...context, ...data }),
							)
							if (result.kind === 'denied') {
								if (result.status === 404) return yield* Effect.fail(notFound())
								setResponseStatus(result.status)
								return yield* Effect.fail(new Error(result.error))
							}
							return { href: result.href }
						}),
				)
			}),
		),
	)
