// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { emailMessageViewValues } from '#universal/email-message-view.ts'

export const loadAdminSystemEmail = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z.string().regex(/^\/admin\/system-email(?:\?[^#\\]*)?$/),
			page: z.number().int().positive(),
			pageSize: z.number().int().positive().max(100),
			messageId: z.string().nullable(),
			view: z.enum(emailMessageViewValues),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ readAdminSystemEmailData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/admin/system-email-data.ts',
								() => import('../../src/admin/system-email-data.ts'),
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
						head: loadDocumentHead('adminSystemEmail', data.returnTo),
					}
				}
				const payload = yield* legacy('readAdminSystemEmailData', () =>
					readAdminSystemEmailData(bindings, data),
				)
				const { auditSystemEmailAccess } = yield* loadServerModule(
					'../../src/admin/system-email-operations.ts',
					() => import('../../src/admin/system-email-operations.ts'),
				)
				yield* legacy('auditSystemEmailAccess', () =>
					auditSystemEmailAccess({
						env: bindings,
						request,
						actorEmail: user.email,
						action: payload.selectedMessage
							? 'adminSystemEmailGet'
							: 'adminSystemEmailList',
						reason: payload.selectedMessage
							? `target_message_id=${payload.selectedMessage.id}`
							: `system_email_list;view=${payload.view}`,
					}),
				)
				return {
					forbidden: false as const,
					payload,
					head: loadDocumentHead(
						'adminSystemEmail',
						url.pathname,
						undefined,
						url.search,
					),
				}
			}),
		),
	)
