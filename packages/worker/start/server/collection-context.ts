import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerOnlyFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import type { OrgOwnedAccountSection } from '#universal/org-pages.ts'

/** Resource scope is explicit. The request remains the authenticated RPC/document. */
export const loadScopedCollection = createServerOnlyFn(
	Effect.fn('collection-context.loadScopedCollection.createServerOnlyFn')(
		function* (input: {
			orgSlug: string
			section: OrgOwnedAccountSection | 'billing' | 'usage'
			returnTo: string
		}) {
			const [
				{ env },
				{ getRequest, setResponseHeader },
				{ getEnv },
				{ requireAuthenticatedPageUser },
				{ loadOrgBindingForSlug },
				{ deriveRequestContext },
				{ orgSectionDenial },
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
					loadServerModule('#app/env.ts', () => import('#app/env.ts')),
					loadServerModule(
						'#app/page-auth.ts',
						() => import('#app/page-auth.ts'),
					),
					loadServerModule(
						'#worker/orgs/repo.ts',
						() => import('#worker/orgs/repo.ts'),
					),
					loadServerModule(
						'#worker/request-context/request-context.ts',
						() => import('#worker/request-context/request-context.ts'),
					),
					loadServerModule(
						'#app/org-request-binding.ts',
						() => import('#app/org-request-binding.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			const bindings = getEnv(env)
			const request = getRequest()
			const authenticated = yield* legacy('requireAuthenticatedPageUser', () =>
				requireAuthenticatedPageUser(request, bindings, {
					redirectTo: input.returnTo,
				}),
			)
			if (authenticated instanceof Response) {
				const cookies = authenticated.headers.getSetCookie()
				if (cookies.length) setResponseHeader('Set-Cookie', cookies)
				return yield* Effect.fail(
					redirect({
						href: authenticated.headers.get('Location') ?? '/login',
						statusCode: authenticated.status,
					}),
				)
			}
			const binding = yield* legacy('loadOrgBindingForSlug', () =>
				loadOrgBindingForSlug(
					bindings.APP_DB,
					authenticated.mcpUser.userId,
					input.orgSlug,
				),
			)
			if (
				!binding ||
				(input.section !== 'billing' &&
					input.section !== 'usage' &&
					orgSectionDenial(binding, input.section))
			)
				return yield* Effect.fail(notFound())
			const user = {
				...authenticated,
				request: deriveRequestContext({
					user: authenticated.mcpUser,
					source: { kind: 'session' },
					orgBinding: binding,
				}),
			}

			setResponseHeader('Cache-Control', 'private, no-store')
			return { bindings, request, user }
		},
	),
)

/** Person-owned settings have no workspace selector. */
export const loadPersonalCollection = createServerOnlyFn(
	Effect.fn('collection-context.loadPersonalCollection.createServerOnlyFn')(
		function* (returnTo: string) {
			const [
				{ env },
				{ getRequest, setResponseHeader },
				{ getEnv },
				{ requireAuthenticatedPageUser },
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
					loadServerModule('#app/env.ts', () => import('#app/env.ts')),
					loadServerModule(
						'#app/page-auth.ts',
						() => import('#app/page-auth.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			const bindings = getEnv(env)
			const request = getRequest()
			const user = yield* legacy('requireAuthenticatedPageUser', () =>
				requireAuthenticatedPageUser(request, bindings, {
					redirectTo: returnTo,
				}),
			)
			if (user instanceof Response) {
				const cookies = user.headers.getSetCookie()
				if (cookies.length) setResponseHeader('Set-Cookie', cookies)
				return yield* Effect.fail(
					redirect({
						href: user.headers.get('Location') ?? '/login',
						statusCode: user.status,
					}),
				)
			}
			setResponseHeader('Cache-Control', 'private, no-store')
			return { bindings, request, user }
		},
	),
)
