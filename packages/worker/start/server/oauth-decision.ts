// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import type { OAuthDecisionData } from '../../src/oauth-handlers.ts'

export const submitOAuthDecision = createServerFn({ method: 'POST' })
	.validator(
		z
			.object({
				search: z
					.string()
					.refine((search) => search === '' || search.startsWith('?')),
				fields: z.record(z.string(), z.string()),
			})
			.refine((input) =>
				['approve', 'deny', 'reset-client', 'guest'].includes(
					input.fields.decision ?? '',
				),
			),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* (): Effect.fn.Return<
				OAuthDecisionData & { successful: boolean },
				unknown
			> {
				const [
					{ publicAuthContext },
					{ decideOAuthAuthorization },
					{ checkPublicFormProtection },
					{ withAccountRequestWriteLease },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
						loadServerModule(
							'../../src/oauth-handlers.ts',
							() => import('../../src/oauth-handlers.ts'),
						),
						loadServerModule(
							'../../src/app/public-form-protection.ts',
							() => import('../../src/app/public-form-protection.ts'),
						),
						loadServerModule(
							'../../src/app/account-write-lease-middleware.ts',
							() => import('../../src/app/account-write-lease-middleware.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { request, env } = yield* publicAuthContext()
				const authorizeUrl = new URL('/oauth/authorize', request.url)
				authorizeUrl.search = data.search
				// Use the original RPC request for identity, cookies, origin and IP checks.
				if ('email' in data.fields || 'password' in data.fields) {
					const protection = yield* checkPublicFormProtection({
						env,
						request,
						body: data.fields,
					})
					if (!protection.ok) {
						if (protection.status) {
							const { setResponseStatus } = yield* loadServerModule(
								'@tanstack/react-start/server',
								() => import('@tanstack/react-start/server'),
							)
							setResponseStatus(protection.status)
						}
						return {
							successful: false,
							ok: false,
							error: protection.error,
						}
					}
				}
				const formData = new FormData()
				for (const [key, value] of Object.entries(data.fields))
					formData.set(key, value)
				// effect-migration: needs packages/worker/src/app/account-write-lease-middleware.ts:withAccountRequestWriteLease write callback typed () => Promise<T>; it should take () => Effect like withAccountWriteLease
				const result = yield* withAccountRequestWriteLease(request, env, () =>
					decideOAuthAuthorization({ request, env, authorizeUrl, formData }),
				)
				if (result instanceof Response) {
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(result.status)
					return yield* Effect.fail(
						new Error(
							'Account deletion is in progress; user-owned writes are disabled.',
						),
					)
				}
				const { setResponseHeader } = yield* loadServerModule(
					'@tanstack/react-start/server',
					() => import('@tanstack/react-start/server'),
				)
				const cookies = result.headers.getSetCookie()
				if (cookies.length) setResponseHeader('Set-Cookie', cookies)
				const retryAfter = result.headers.get('Retry-After')
				if (retryAfter) setResponseHeader('Retry-After', retryAfter)
				return { ...result.data, successful: result.status < 400 }
			}),
		),
	)
