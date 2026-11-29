// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { redirect } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const accountContext = Effect.fn('org-organizations.accountContext')(
	function* () {
		const [
			{ env },
			{ getEnv },
			{ getRequest, setResponseHeader },
			{ setAuthSessionSecret },
			{ requireAuthenticatedPageUser },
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
					'../../src/app/page-auth.ts',
					() => import('../../src/app/page-auth.ts'),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const bindings = getEnv(env)
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		const request = getRequest()
		setResponseHeader('Cache-Control', 'no-store')
		const user = yield* legacy('requireAuthenticatedPageUser', () =>
			requireAuthenticatedPageUser(request, bindings, {
				redirectTo: '/account/organizations',
			}),
		)
		if (user instanceof Response) {
			const cookies = user.headers.getSetCookie()
			if (cookies.length) setResponseHeader('Set-Cookie', cookies)
			return yield* Effect.fail(
				redirect({ href: user.headers.get('Location') ?? '/login' }),
			)
		}
		return { env: bindings, request, user }
	},
)
export const loadOrganizations = createServerFn({ method: 'GET' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const { env, user } = yield* accountContext()
			const { loadAccountOrganizationsData } = yield* loadServerModule(
				'../../src/app/handlers/account-organizations.ts',
				() => import('../../src/app/handlers/account-organizations.ts'),
			)
			return yield* legacy('loadAccountOrganizationsData', () =>
				loadAccountOrganizationsData(env, user),
			)
		}),
	),
)
export const createOrg = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			displayName: z.string(),
			slug: z.string(),
			profileVisibility: z.enum(['public', 'private']).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { createWebsiteOrganization }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/account-organizations.ts',
								() => import('../../src/app/handlers/account-organizations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return yield* legacy('createWebsiteOrganization', () =>
							createWebsiteOrganization({ ...context, ...data }),
						)
					}),
				)
			}),
		),
	)

export const restoreOrganization = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			orgSlug: z
				.string()
				.trim()
				.regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { restoreWebsiteOrganization }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/account-organizations.ts',
								() => import('../../src/app/handlers/account-organizations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return yield* legacy('restoreWebsiteOrganization', () =>
							restoreWebsiteOrganization({ ...context, ...data }),
						)
					}),
				)
			}),
		),
	)
