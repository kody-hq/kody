// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import {
	getRequest,
	setResponseHeader,
	setResponseStatus,
} from '@tanstack/react-start/server'
import { z } from 'zod'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'

function authorizeRequest(request: Request, search: string) {
	return new Request(
		new URL(`${packageAppOauthPaths.authorize}${search}`, request.url),
		{ headers: request.headers },
	)
}

export const loadPackageAppOauthConsent = createServerFn({ method: 'GET' })
	.validator(
		z
			.string()
			.refine(
				(search) => search === '' || search.startsWith('?'),
				'Invalid authorization search',
			),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { resolvePackageAppOauth: resolve } = yield* loadServerModule(
					'./package-app-oauth-protocol.ts',
					() => import('./package-app-oauth-protocol.ts'),
				)
				setResponseHeader('Cache-Control', 'private, no-store')
				setResponseHeader('Referrer-Policy', 'no-referrer')
				const result = yield* resolve(
					authorizeRequest(getRequest(), data),
					false,
				)
				if (result instanceof Response) {
					const location = result.headers.get('Location')
					if (location)
						return yield* Effect.fail(
							redirect({ href: location, reloadDocument: true }),
						)
					setResponseStatus(result.status)
					return yield* Effect.fail(
						new Error(
							yield* Effect.mapError(
								outbound('package-app-oauth.text', () => result.text(), {
									timeout: 'Infinity',
								}),
								outboundCause,
							),
						),
					)
				}
				return result.consent
			}),
		),
	)

export const decidePackageAppOauthConsent = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			fields: z.record(z.string(), z.string()),
			decision: z.enum(['approve', 'deny']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { resolvePackageAppOauth: resolve } = yield* loadServerModule(
					'./package-app-oauth-protocol.ts',
					() => import('./package-app-oauth-protocol.ts'),
				)
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						const [{ checkAuthRateLimit }, { getRequestIp }] =
							yield* Effect.all(
								[
									loadServerModule(
										'../../src/app/rate-limit.ts',
										() => import('../../src/app/rate-limit.ts'),
									),
									loadServerModule(
										'../../src/audit-log.ts',
										() => import('../../src/audit-log.ts'),
									),
								],
								{ concurrency: 'unbounded' },
							)
						const limit = yield* legacy('checkAuthRateLimit', () =>
							checkAuthRateLimit(
								env,
								`auth:ip:${getRequestIp(request) ?? 'unknown'}`,
							),
						)
						if (!limit.allowed) {
							setResponseStatus(429)
							setResponseHeader(
								'Retry-After',
								String(limit.retryAfterSeconds ?? 60),
							)
							return yield* Effect.fail(
								new Error('Too many requests. Please try again later.'),
							)
						}
						const headers = new Headers(request.headers)
						headers.set('Content-Type', 'application/x-www-form-urlencoded')
						headers.delete('Content-Length')
						const result = yield* resolve(
							new Request(
								new URL(packageAppOauthPaths.authorize, request.url),
								{
									method: 'POST',
									headers,
									body: new URLSearchParams({
										...data.fields,
										decision: data.decision,
									}),
								},
							),
							false,
						)
						if (!(result instanceof Response))
							return yield* Effect.fail(
								new Error(
									'Authorization decisions must return a protocol response',
								),
							)
						const location = result.headers.get('Location')
						if (location)
							return yield* Effect.fail(
								redirect({ href: location, reloadDocument: true }),
							)
						return yield* Effect.fail(
							new Error(
								yield* Effect.mapError(
									outbound('package-app-oauth.text', () => result.text(), {
										timeout: 'Infinity',
									}),
									outboundCause,
								),
							),
						)
					}),
				)
			}),
		),
	)
