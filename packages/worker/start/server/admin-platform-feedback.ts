// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const loadAdminPlatformFeedback = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z.string().regex(/^\/admin\/platform-feedback(?:\?[^#\\]*)?$/),
			page: z.number().int().positive(),
			pageSize: z.number().int().positive().max(100),
			status: z.string().nullable(),
			category: z.string().nullable(),
			feedbackId: z.string().nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ readAdminPlatformFeedbackData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/admin-platform-feedback-data.ts',
								() => import('../../src/app/admin-platform-feedback-data.ts'),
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
				const { bindings, request, url, user } = yield* readAdminPageContext(
					data.returnTo,
				)
				if (!user) {
					return {
						forbidden: true as const,
						head: loadDocumentHead('adminPlatformFeedback', data.returnTo),
					}
				}
				const payload = yield* legacy('readAdminPlatformFeedbackData', () =>
					readAdminPlatformFeedbackData(bindings, data),
				)
				const { auditPlatformFeedbackRead } = yield* loadServerModule(
					'../../src/admin/platform-feedback-operations.ts',
					() => import('../../src/admin/platform-feedback-operations.ts'),
				)
				const { readAdminPlatformFeedbackId } = yield* loadServerModule(
					'../../src/app/admin-platform-feedback-data.ts',
					() => import('../../src/app/admin-platform-feedback-data.ts'),
				)
				const feedbackId = readAdminPlatformFeedbackId(data.feedbackId)
				yield* legacy('auditPlatformFeedbackRead', () =>
					auditPlatformFeedbackRead({
						env: bindings,
						request,
						actorEmail: user.email,
						action: feedbackId
							? 'adminPlatformFeedbackGet'
							: 'adminPlatformFeedbackList',
						feedbackId,
						notFound: feedbackId !== null && payload.selectedFeedback === null,
					}),
				)
				return {
					forbidden: false as const,
					payload,
					head: loadDocumentHead(
						'adminPlatformFeedback',
						url.pathname,
						undefined,
						url.search,
					),
				}
			}),
		),
	)
