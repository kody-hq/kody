// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { z } from 'zod'

export const loadCreditsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			cursor: z.string().nullable().optional(),
			search: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead, WebsiteAuthenticationError } =
					yield* loadServerModule(
						'./mutation-context.ts',
						() => import('./mutation-context.ts'),
					)
				const { loadAuthorizedOrgCredits } = yield* loadServerModule(
					'#app/org-credits-access.ts',
					() => import('#app/org-credits-access.ts'),
				)
				const { InvalidCreditLedgerCursorError } = yield* loadServerModule(
					'#app/org-credits-data.ts',
					() => import('#app/org-credits-data.ts'),
				)
				const { loadDocumentHead } = yield* loadServerModule(
					'./document-head.ts',
					() => import('./document-head.ts'),
				)
				const pathname = `/@${data.orgSlug}/-/credits`
				const search = new URLSearchParams(data.search ?? '')
				if (data.cursor != null) search.set('cursor', data.cursor)
				const href = pathname + (search.size ? `?${search}` : '')
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						return yield* withWebsiteRead(
							{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
							({ env, user }) =>
								Effect.gen(function* () {
									const payload = yield* legacy(
										'loadAuthorizedOrgCredits',
										() =>
											loadAuthorizedOrgCredits({
												env,
												user,
												cursor: data.cursor,
											}),
									)
									if (!payload) return yield* Effect.fail(notFound())
									return {
										payload,
										head: loadDocumentHead(
											'orgCredits',
											pathname,
											{ orgCredits: payload },
											search.toString(),
										),
									}
								}),
						)
					}),
					(cause1) => {
						const error = Cause.squash(cause1)
						return Effect.gen(function* () {
							if (error instanceof WebsiteAuthenticationError)
								return yield* Effect.fail(
									redirect({
										href: `/login?redirectTo=${encodeURIComponent(href)}`,
									}),
								)
							if (error instanceof InvalidCreditLedgerCursorError) {
								search.delete('cursor')
								return yield* Effect.fail(
									redirect({
										href: pathname + (search.size ? `?${search}` : ''),
									}),
								)
							}
							if (
								error instanceof Error &&
								error.message === 'Organization not found.'
							)
								return yield* Effect.fail(notFound())
							return yield* Effect.fail(error)
						})
					},
				)
			}),
		),
	)
