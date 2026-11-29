// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const redirectAccountCredits = createServerFn({ method: 'GET' })
	.validator(z.string().regex(/^\/account\/credits(?:\?[^#]*)?$/))
	.handler(({ data: href }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead, WebsiteAuthenticationError } =
					yield* loadServerModule(
						'./mutation-context.ts',
						() => import('./mutation-context.ts'),
					)
				const { redirect } = yield* loadServerModule(
					'@tanstack/react-router',
					() => import('@tanstack/react-router'),
				)
				const { accountCreditsRedirectUrl } = yield* loadServerModule(
					'#app/handlers/account-credits.ts',
					() => import('#app/handlers/account-credits.ts'),
				)
				const { personalUsageSlug } = yield* loadServerModule(
					'#app/handlers/account-usage.ts',
					() => import('#app/handlers/account-usage.ts'),
				)
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						return yield* withWebsiteRead({}, ({ user, env, request }) =>
							Effect.gen(function* () {
								const slug = yield* legacy('personalUsageSlug', () =>
									personalUsageSlug(env, user),
								)
								return yield* Effect.fail(
									redirect({
										href: accountCreditsRedirectUrl(
											new URL(href, request.url).href,
											slug,
										),
										statusCode: 302,
										headers: { 'Cache-Control': 'private, no-store' },
									}),
								)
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
										statusCode: 302,
									}),
								)
							return yield* Effect.fail(error)
						})
					},
				)
			}),
		),
	)
