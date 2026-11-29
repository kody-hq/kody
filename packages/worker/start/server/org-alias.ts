// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect, notFound } from '@tanstack/react-router'
import { z } from 'zod'
import { orgResourcePathForAccountPath } from '#universal/org-pages.ts'

/** Old account resource bookmarks now resolve to the authenticated person's signup org. */
export const resolveOrgAlias = createServerFn({ method: 'GET' })
	.validator(
		z.string().refine((href) => {
			if (!href.startsWith('/') || href.includes('\\')) return false
			const url = new URL(href, 'https://kody.local')
			return (
				url.origin === 'https://kody.local' &&
				url.pathname.startsWith('/account/')
			)
		}, 'Invalid account resource URL'),
	)
	.handler(({ data: href }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ loadSessionInfo },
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
							'../../src/app/session-info.ts',
							() => import('../../src/app/session-info.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const original = getRequest()
				const destination = new URL(href, original.url)
				setResponseHeader('Cache-Control', 'no-store')
				const { session, setCookie } = yield* legacy('loadSessionInfo', () =>
					loadSessionInfo(original, bindings),
				)
				if (setCookie) setResponseHeader('Set-Cookie', setCookie)
				if (!session)
					return yield* Effect.fail(
						redirect({ href: `/login?redirectTo=${encodeURIComponent(href)}` }),
					)
				const personal = session.organizations.find((org) => org.personal)
				if (!personal) return yield* Effect.fail(notFound())
				const url = destination
				const path = orgResourcePathForAccountPath(
					url.pathname.replace(
						/^\/account\/connections(?=\/|$)/,
						'/account/agents',
					),
					personal.slug,
				)
				if (!path) return yield* Effect.fail(notFound())
				return yield* Effect.fail(
					redirect({ href: path + url.search + url.hash, statusCode: 302 }),
				)
			}),
		),
	)
