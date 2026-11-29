// effect-edge: TanStack Start server function and account request write lease callback
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'

export const loadBillingCompletion = createServerFn({ method: 'GET' })
	.validator((data: { orgSlug: string; sessionId: string | null }) => {
		if (
			!data ||
			typeof data.orgSlug !== 'string' ||
			!/^[a-zA-Z0-9_-]+$/.test(data.orgSlug) ||
			(data.sessionId !== null && typeof data.sessionId !== 'string')
		)
			throw new Error('Invalid checkout completion input')
		return { orgSlug: data.orgSlug, sessionId: data.sessionId }
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest, setResponseHeader, setResponseStatus },
					{ getEnv },
					{ setAuthSessionSecret },
					{ completeOrgBillingCheckout },
					{ loadDocumentHead },
					{ requireAuthenticatedPageUser },
					{ loadOrgBindingForSlug },
					{ deriveRequestContext },
					{ orgBillingPath },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-billing.ts',
							() => import('../../src/app/handlers/org-billing.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'../../src/app/page-auth.ts',
							() => import('../../src/app/page-auth.ts'),
						),
						loadServerModule(
							'../../src/orgs/repo.ts',
							() => import('../../src/orgs/repo.ts'),
						),
						loadServerModule(
							'../../src/request-context/request-context.ts',
							() => import('../../src/request-context/request-context.ts'),
						),
						loadServerModule(
							'../../universal/org-pages.ts',
							() => import('../../universal/org-pages.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				if (getRequest().method !== 'GET') {
					setResponseStatus(405)
					setResponseHeader('Allow', 'GET')
					return yield* Effect.fail(new Error('Method not allowed.'))
				}
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const request = getRequest()
				const pathname = `${orgBillingPath(data.orgSlug)}/success`
				const search = new URLSearchParams()
				if (data.sessionId !== null) search.set('session_id', data.sessionId)
				const href = pathname + (search.size ? `?${search}` : '')
				const { withAccountRequestWriteLease } = yield* loadServerModule(
					'../../src/app/account-write-lease-middleware.ts',
					() => import('../../src/app/account-write-lease-middleware.ts'),
				)
				const result = yield* legacy('withAccountRequestWriteLease', () =>
					withAccountRequestWriteLease(request, bindings, () =>
						runEdge(
							Effect.gen(function* () {
								const authenticated = yield* legacy(
									'requireAuthenticatedPageUser',
									() =>
										requireAuthenticatedPageUser(request, bindings, {
											redirectTo: href,
										}),
								)

								if (authenticated instanceof Response) return authenticated
								const binding = yield* legacy('loadOrgBindingForSlug', () =>
									loadOrgBindingForSlug(
										bindings.APP_DB,
										authenticated.mcpUser.userId,
										data.orgSlug,
									),
								)
								if (!binding)
									return {
										ok: false as const,
										status: 404,
										error: 'Organization unavailable.',
									}
								const user = {
									...authenticated,
									request: deriveRequestContext({
										user: authenticated.mcpUser,
										source: { kind: 'session' },
										orgBinding: binding,
									}),
								}
								return yield* legacy('completeOrgBillingCheckout', () =>
									completeOrgBillingCheckout({
										request,
										env: bindings,
										user,
										...data,
									}),
								)
							}),
						),
					),
				)

				if (result instanceof Response) {
					const cookies = result.headers.getSetCookie()
					if (cookies.length) setResponseHeader('Set-Cookie', cookies)
					const location = result.headers.get('Location')
					if (!location) {
						setResponseStatus(result.status)
						// The shared write lease returns its account lifecycle error as JSON.
						const body: unknown = yield* Effect.mapError(
							outbound('billing-completion.json', () => result.json(), {
								timeout: 'Infinity',
							}),
							outboundCause,
						)
						const message =
							body &&
							typeof body === 'object' &&
							'error' in body &&
							body.error &&
							typeof body.error === 'object' &&
							'message' in body.error &&
							typeof body.error.message === 'string'
								? body.error.message
								: 'Checkout completion failed.'
						return yield* Effect.fail(new Error(message))
					}
					return yield* Effect.fail(
						redirect({
							href: location,
							statusCode: result.status,
						}),
					)
				}
				if (!result.ok) {
					if (result.status === 404) return yield* Effect.fail(notFound())
					setResponseStatus(result.status)
					return yield* Effect.fail(new Error(result.error))
				}
				return {
					payload: result,
					head: loadDocumentHead('orgBillingSuccess', pathname, {
						accountBillingSuccess: result,
					}),
				}
			}),
		),
	)
