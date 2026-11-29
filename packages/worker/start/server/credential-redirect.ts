// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const redirectCredentialEntry = createServerFn({ method: 'GET' })
	.validator((href: string) => {
		if (
			typeof href !== 'string' ||
			!/^\/(connect\/credential|account\/credentials)(?:\?[^#]*)?$/.test(href)
		)
			throw new Error('Invalid credential entry URL.')
		return href
	})
	.handler(({ data: href }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead, WebsiteAuthenticationError } =
					yield* loadServerModule(
						'./mutation-context.ts',
						() => import('./mutation-context.ts'),
					)
				const { signupOrgCredentialCreateHref } = yield* loadServerModule(
					'#app/handlers/connect-credential.ts',
					() => import('#app/handlers/connect-credential.ts'),
				)
				const { orgResourcePath } = yield* loadServerModule(
					'#universal/org-pages.ts',
					() => import('#universal/org-pages.ts'),
				)
				const url = new URL(href, 'https://kody.local')
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						return yield* withWebsiteRead({}, ({ user }) =>
							Effect.gen(function* () {
								const destination =
									url.pathname === '/connect/credential'
										? signupOrgCredentialCreateHref(user, url.search)
										: orgResourcePath(
												user.request.org.slug || user.username,
												'credentials',
											) + url.search

								return yield* Effect.fail(
									redirect({
										href: destination,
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
										headers: { 'Cache-Control': 'private, no-store' },
									}),
								)
							return yield* Effect.fail(error)
						})
					},
				)
			}),
		),
	)
