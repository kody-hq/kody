// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'

export const loadPendingVerification = createServerFn({ method: 'GET' })
	.validator((search: string) => {
		if (
			typeof search !== 'string' ||
			(search !== '' && !search.startsWith('?'))
		)
			throw new Error('Invalid search')
		return search
	})
	.handler(({ data: search }) =>
		runEdge(
			Effect.gen(function* () {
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
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'../../src/app/page-auth.ts',
							() => import('../../src/app/page-auth.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const user = yield* legacy('requireAuthenticatedPageUser', () =>
					requireAuthenticatedPageUser(getRequest(), getEnv(env), {
						redirectTo: `/pending-verification${search}`,
					}),
				)
				if (user instanceof Response) {
					const cookie = user.headers.get('Set-Cookie')
					if (cookie) setResponseHeader('Set-Cookie', cookie)
					return yield* Effect.fail(
						redirect({
							href: user.headers.get('Location') ?? '/login',
							statusCode: user.status,
						}),
					)
				}
				if (user.emailVerified)
					return yield* Effect.fail(
						redirect({
							href:
								normalizeRedirectTo(
									new URLSearchParams(search).get('redirectTo'),
								) ?? '/onboarding',
							statusCode: 302,
						}),
					)
				return {
					ok: true as const,
					email: user.email,
					emailVerificationDelivery: user.emailVerificationDelivery ?? null,
				}
			}),
		),
	)
