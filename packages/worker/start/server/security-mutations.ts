// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const deletePasskey = createServerFn({ method: 'POST' })
	.validator(z.object({ passkeyId: z.string() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteAccountPasskey } = yield* loadServerModule(
					'../../src/app/handlers/account-passkeys.ts',
					() => import('../../src/app/handlers/account-passkeys.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('deleteAccountPasskey', () =>
							deleteAccountPasskey({ ...context, ...data }),
						)
						if ('error' in result)
							return yield* Effect.fail(new Error(result.error))
						return result
					}),
				)
			}),
		),
	)
export const renamePasskey = createServerFn({ method: 'POST' })
	.validator(z.object({ passkeyId: z.string(), name: z.string().optional() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { renameAccountPasskey } = yield* loadServerModule(
					'../../src/app/handlers/account-passkeys.ts',
					() => import('../../src/app/handlers/account-passkeys.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('renameAccountPasskey', () =>
							renameAccountPasskey({ ...context, ...data }),
						)
						if ('error' in result)
							return yield* Effect.fail(new Error(result.error))
						return result
					}),
				)
			}),
		),
	)
export const startTwoFactorSetup = createServerFn({ method: 'POST' })
	.validator(z.object({}))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { startAccountTwoFactorSetup } = yield* loadServerModule(
					'../../src/app/handlers/account-two-factor.ts',
					() => import('../../src/app/handlers/account-two-factor.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('startAccountTwoFactorSetup', () =>
							startAccountTwoFactorSetup({ ...context, ...data }),
						)
						if ('retryAfter' in result) {
							const { setResponseHeader } = yield* loadServerModule(
								'@tanstack/react-start/server',
								() => import('@tanstack/react-start/server'),
							)
							setResponseHeader('Retry-After', result.retryAfter)
						}
						return result
					}),
				)
			}),
		),
	)
export const confirmTwoFactorSetup = createServerFn({ method: 'POST' })
	.validator(z.object({ code: z.string() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { confirmAccountTwoFactorSetup } = yield* loadServerModule(
					'../../src/app/handlers/account-two-factor.ts',
					() => import('../../src/app/handlers/account-two-factor.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('confirmAccountTwoFactorSetup', () =>
							confirmAccountTwoFactorSetup({ ...context, ...data }),
						)
						if ('retryAfter' in result) {
							const { setResponseHeader } = yield* loadServerModule(
								'@tanstack/react-start/server',
								() => import('@tanstack/react-start/server'),
							)
							setResponseHeader('Retry-After', result.retryAfter)
						}
						return result
					}),
				)
			}),
		),
	)
export const cancelTwoFactorSetup = createServerFn({ method: 'POST' })
	.validator(z.object({}))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { cancelAccountTwoFactorSetup } = yield* loadServerModule(
					'../../src/app/handlers/account-two-factor.ts',
					() => import('../../src/app/handlers/account-two-factor.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('cancelAccountTwoFactorSetup', () =>
							cancelAccountTwoFactorSetup({ ...context, ...data }),
						)
						if ('retryAfter' in result) {
							const { setResponseHeader } = yield* loadServerModule(
								'@tanstack/react-start/server',
								() => import('@tanstack/react-start/server'),
							)
							setResponseHeader('Retry-After', result.retryAfter)
						}
						return result
					}),
				)
			}),
		),
	)
export const disableTwoFactor = createServerFn({ method: 'POST' })
	.validator(z.object({ code: z.string() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { disableAccountTwoFactor } = yield* loadServerModule(
					'../../src/app/handlers/account-two-factor.ts',
					() => import('../../src/app/handlers/account-two-factor.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('disableAccountTwoFactor', () =>
							disableAccountTwoFactor({ ...context, ...data }),
						)
						if ('retryAfter' in result) {
							const { setResponseHeader } = yield* loadServerModule(
								'@tanstack/react-start/server',
								() => import('@tanstack/react-start/server'),
							)
							setResponseHeader('Retry-After', result.retryAfter)
						}
						return result
					}),
				)
			}),
		),
	)
export const changePassword = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			currentPassword: z.string().optional(),
			newPassword: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { changeAccountPassword } = yield* loadServerModule(
					'../../src/app/handlers/account-password.ts',
					() => import('../../src/app/handlers/account-password.ts'),
				)
				const { setResponseHeader } = yield* loadServerModule(
					'@tanstack/react-start/server',
					() => import('@tanstack/react-start/server'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('changeAccountPassword', () =>
							changeAccountPassword({ ...context, body: data }),
						)
						if (result.sessionCookie)
							setResponseHeader('Set-Cookie', result.sessionCookie)
						if (result.retryAfter)
							setResponseHeader('Retry-After', result.retryAfter)
						return result.payload
					}),
				)
			}),
		),
	)

export const deleteOwnAccount = createServerFn({ method: 'POST' })
	.validator(
		z.object({ confirmation: z.string(), password: z.string().optional() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { env } = yield* loadServerModule(
					'cloudflare:workers',
					() => import('cloudflare:workers'),
				)
				const { getEnv } = yield* loadServerModule(
					'#app/env.ts',
					() => import('#app/env.ts'),
				)
				const { getRequest, setResponseHeader } = yield* loadServerModule(
					'@tanstack/react-start/server',
					() => import('@tanstack/react-start/server'),
				)
				const { readAuthenticatedAppUserForDeletion } = yield* loadServerModule(
					'#app/authenticated-user.ts',
					() => import('#app/authenticated-user.ts'),
				)
				const { deleteAccount } = yield* loadServerModule(
					'../../src/app/handlers/account-delete.ts',
					() => import('../../src/app/handlers/account-delete.ts'),
				)
				const request = getRequest()
				const bindings = getEnv(env)
				const user = yield* legacy('readAuthenticatedAppUserForDeletion', () =>
					readAuthenticatedAppUserForDeletion(request, bindings),
				)
				if (!user) return yield* Effect.fail(new Error('Please sign in again.'))
				// Deletion acquires its exclusive lifecycle lock itself, never a normal write lease.
				const result = yield* legacy('deleteAccount', () =>
					deleteAccount({
						env: bindings,
						request,
						user,
						body: data,
					}),
				)
				if ('sessionCookie' in result && result.sessionCookie)
					setResponseHeader('Set-Cookie', result.sessionCookie)
				return result.payload
			}),
		),
	)

export const signOut = createServerFn({ method: 'POST' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const { getRequest, setResponseHeader } = yield* loadServerModule(
				'@tanstack/react-start/server',
				() => import('@tanstack/react-start/server'),
			)
			const { destroyAuthCookie, isSecureRequest, setAuthSessionSecret } =
				yield* loadServerModule(
					'#app/auth-session.ts',
					() => import('#app/auth-session.ts'),
				)
			const { env } = yield* loadServerModule(
				'cloudflare:workers',
				() => import('cloudflare:workers'),
			)
			const { getEnv } = yield* loadServerModule(
				'#app/env.ts',
				() => import('#app/env.ts'),
			)
			setAuthSessionSecret(getEnv(env).COOKIE_SECRET)
			setResponseHeader(
				'Set-Cookie',
				yield* legacy('destroyAuthCookie', () =>
					destroyAuthCookie(isSecureRequest(getRequest())),
				),
			)
			return { ok: true }
		}),
	),
)
