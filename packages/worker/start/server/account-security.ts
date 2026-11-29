// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const loadAccountSecurity = createServerFn({ method: 'GET' })
	.validator((page: 'passkeys' | 'two-factor') => {
		if (page !== 'passkeys' && page !== 'two-factor')
			throw new Error('Unknown security page')
		return page
	})
	.handler(({ data: page }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest, setResponseHeader },
					{ getEnv },
					{ setAuthSessionSecret },
					{ requireAuthenticatedPageUser },
					{ loadPasskeysPayload },
					{ loadTwoFactorStatus },
					{ loadDocumentHead },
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
							'../../src/app/page-auth.ts',
							() => import('../../src/app/page-auth.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-passkeys.ts',
							() => import('../../src/app/handlers/account-passkeys.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-two-factor.ts',
							() => import('../../src/app/handlers/account-two-factor.ts'),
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
				const path = `/account/${page}`
				const user = yield* legacy('requireAuthenticatedPageUser', () =>
					requireAuthenticatedPageUser(getRequest(), bindings, {
						redirectTo: path,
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
				return page === 'passkeys'
					? {
							page,
							payload: yield* legacy('loadPasskeysPayload', () =>
								loadPasskeysPayload(bindings.APP_DB, user.userId),
							),
							head: loadDocumentHead('accountPasskeys', path),
						}
					: {
							page,
							payload: yield* legacy('loadTwoFactorStatus', () =>
								loadTwoFactorStatus(bindings.APP_DB, user.userId),
							),
							head: loadDocumentHead('accountTwoFactor', path),
						}
			}),
		),
	)
