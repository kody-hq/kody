// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { docHref, resolveLegacyDocSlug } from '#universal/docs-nav.ts'

export const loadDoc = createServerFn({ method: 'GET' })
	.validator((data: { slug: string; search?: string }) => {
		if (
			typeof data.slug !== 'string' ||
			!data.slug ||
			data.slug.includes('/') ||
			data.slug.includes('.')
		)
			throw notFound()
		return {
			slug: data.slug,
			search: typeof data.search === 'string' ? data.search : '',
		}
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const alias = resolveLegacyDocSlug(data.slug)
				if (alias.slug !== data.slug)
					return yield* Effect.fail(
						redirect({
							href: `${docHref(alias.slug)}${data.search}${alias.fragment ? `#${alias.fragment}` : ''}`,
							statusCode: 308,
							headers: { 'Cache-Control': 'public, max-age=3600' },
						}),
					)
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ loadAccessibleDocDetail },
					{ loadSessionInfo },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/docs.ts',
							() => import('../../src/app/handlers/docs.ts'),
						),
						loadServerModule(
							'../../src/app/session-info.ts',
							() => import('../../src/app/session-info.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const request = getRequest()
				// The envelope includes the viewer session, so it must never enter a shared cache.
				setResponseHeader('Cache-Control', 'private, no-store')
				const detail = yield* legacy('loadAccessibleDocDetail', () =>
					loadAccessibleDocDetail(request, bindings, data.slug),
				)
				if (!detail) return yield* Effect.fail(notFound())
				const { doc } = detail
				const { session, setCookie } = yield* legacy('loadSessionInfo', () =>
					loadSessionInfo(request, bindings),
				)
				if (setCookie) setResponseHeader('Set-Cookie', setCookie)
				return {
					doc,
					session,
					head: loadDocumentHead('docDetail', docHref(doc.slug), {
						docDetail: doc,
					}),
				}
			}),
		),
	)

export const loadDocsConnect = createServerFn({ method: 'GET' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [
				{ listProviderGuides, toGuideSummary },
				{ env },
				{ getEnv },
				{ getRequest },
				{ requestIsDocsAdmin },
				{ setAuthSessionSecret },
				{ loadDocumentHead },
			] = yield* Effect.all(
				[
					loadServerModule(
						'../../src/guides/catalog.ts',
						() => import('../../src/guides/catalog.ts'),
					),
					loadServerModule(
						'cloudflare:workers',
						() => import('cloudflare:workers'),
					),
					loadServerModule(
						'../../src/app/env.ts',
						() => import('../../src/app/env.ts'),
					),
					loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					),
					loadServerModule(
						'../../src/app/docs-access.ts',
						() => import('../../src/app/docs-access.ts'),
					),
					loadServerModule(
						'../../src/app/auth-session.ts',
						() => import('../../src/app/auth-session.ts'),
					),
					loadServerModule(
						'./document-head.ts',
						() => import('./document-head.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			const bindings = getEnv(env)
			setAuthSessionSecret(bindings.COOKIE_SECRET)
			const data = {
				ok: true as const,
				guides: listProviderGuides().map(toGuideSummary),
			}
			return {
				data,
				isAdmin: yield* legacy('requestIsDocsAdmin', () =>
					requestIsDocsAdmin(getRequest(), bindings),
				),
				head: loadDocumentHead('docsConnect', '/docs/connect', {
					docsConnect: data,
				}),
			}
		}),
	),
)
