// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const authenticateWebsite = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ authenticateWebsite: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/auth-operations.ts',
							() => import('../../src/identity/auth-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							url: new URL('/login', request.url),
							body: data,
						}),
					),
				)
			}),
		),
	)

export const requestWebsitePasswordReset = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ requestWebsitePasswordReset: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/password-reset-operations.ts',
							() => import('../../src/identity/password-reset-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							url: new URL('/reset-password', request.url),
							body: data,
						}),
					),
				)
			}),
		),
	)

export const confirmWebsitePasswordReset = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ confirmWebsitePasswordReset: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/password-reset-operations.ts',
							() => import('../../src/identity/password-reset-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							url: new URL('/reset-password', request.url),
							body: data,
						}),
					),
				)
			}),
		),
	)

export const verifyWebsiteTwoFactor = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ verifyWebsiteTwoFactor: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/verify-operations.ts',
							() => import('../../src/identity/verify-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							url: new URL('/verify', request.url),
							body: data,
						}),
					),
				)
			}),
		),
	)

export const requestWebsiteEmailChange = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ requestWebsiteEmailChange: operation },
					{ publishAuthResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/account-email-change-operations.ts',
							() =>
								import('../../src/identity/account-email-change-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return publishAuthResult(
							yield* legacy('operation', () =>
								operation({
									env,
									request,
									url: new URL('/account', request.url),
									body: data,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const requestWebsiteEmailRelease = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ requestWebsiteEmailRelease: operation },
					{ publishAuthResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/account-email-claim-release-operations.ts',
							() =>
								import('../../src/identity/account-email-claim-release-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return publishAuthResult(
							yield* legacy('operation', () =>
								operation({
									env,
									request,
									url: new URL('/account', request.url),
									body: data,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const resendWebsiteVerification = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ resendWebsiteVerification: operation },
					{ publishAuthResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/account-resend-verification-operations.ts',
							() =>
								import('../../src/identity/account-resend-verification-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return publishAuthResult(
							yield* legacy('operation', () =>
								operation({
									env,
									request,
									url: new URL('/account', request.url),
									body: data,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const webauthnRegistrationOptions = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ webauthnRegistrationOptions: operation },
					{ publishAuthResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/webauthn-operations.ts',
							() => import('../../src/identity/webauthn-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return publishAuthResult(
							yield* legacy('operation', () =>
								operation({
									env,
									request,
									url: new URL('/account/security', request.url),
									body: data,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const webauthnRegistrationVerify = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ webauthnRegistrationVerify: operation },
					{ publishAuthResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/webauthn-operations.ts',
							() => import('../../src/identity/webauthn-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return publishAuthResult(
							yield* legacy('operation', () =>
								operation({
									env,
									request,
									url: new URL('/account/security', request.url),
									body: {
										...data,
										response: data.response as Parameters<
											typeof operation
										>[0]['body']['response'],
									},
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const webauthnAuthenticationOptions = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ webauthnAuthenticationOptions: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/webauthn-operations.ts',
							() => import('../../src/identity/webauthn-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							url: new URL('/login', request.url),
							body: data,
						}),
					),
				)
			}),
		),
	)

export const webauthnAuthenticationVerify = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ webauthnAuthenticationVerify: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/webauthn-operations.ts',
							() => import('../../src/identity/webauthn-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							url: new URL('/login', request.url),
							body: {
								...data,
								response: data.response as Parameters<
									typeof operation
								>[0]['body']['response'],
							},
						}),
					),
				)
			}),
		),
	)

export const readWebsiteAuthProviders = createServerFn({
	method: 'GET',
}).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [{ env }, { getEnv }, { publicAuthProvidersLoaderData }] =
				yield* Effect.all(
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
							'../../src/app/public-auth-providers.ts',
							() => import('../../src/app/public-auth-providers.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
			return publicAuthProvidersLoaderData(getEnv(env))
		}),
	),
)
export const startWebsiteOAuth = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			provider: z.string(),
			search: z.string(),
			body: z.object({
				kody_hp: z.string().optional(),
				turnstileToken: z.string().optional(),
			}),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ startWebsiteOAuth: operation },
					{ publicAuthContext, publishAuthResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/oauth-start-operation.ts',
							() => import('../../src/identity/oauth-start-operation.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { request, env } = yield* publicAuthContext()
				const url = new URL('/login', request.url)
				url.search = data.search
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							url,
							body: data.body,
							provider: data.provider,
						}),
					),
				)
			}),
		),
	)

export const checkWebsiteUsernameAvailability = createServerFn({
	method: 'POST',
})
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ checkWebsiteUsernameAvailability: operation },
					{ publishAuthResult, publicUsernameCheckContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/username-availability-operations.ts',
							() =>
								import('../../src/identity/username-availability-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicUsernameCheckContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							body: data,
						}),
					),
				)
			}),
		),
	)

export const completeOauthPendingSignup = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ completeOauthPendingSignup: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/oauth-pending-signup-operations.ts',
							() =>
								import('../../src/identity/oauth-pending-signup-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({
							env,
							request,
							body: data,
						}),
					),
				)
			}),
		),
	)

export const restoreDeletedAccount = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ restoreDeletedAccount: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/account-recovery-operations.ts',
							() => import('../../src/identity/account-recovery-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({ env, request, body: data }),
					),
				)
			}),
		),
	)

export const leaveAccountRecovery = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ leaveAccountRecovery: operation },
					{ publishAuthResult, publicAuthContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/identity/account-recovery-operations.ts',
							() => import('../../src/identity/account-recovery-operations.ts'),
						),
						loadServerModule(
							'./auth-mutation-context.ts',
							() => import('./auth-mutation-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { env, request } = yield* publicAuthContext()
				return publishAuthResult(
					yield* legacy('operation', () =>
						operation({ env, request, body: data }),
					),
				)
			}),
		),
	)
