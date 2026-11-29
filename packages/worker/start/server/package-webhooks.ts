// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { PackageWebhooksDenied } from '#universal/loader-data.ts'
import { packageWebhookApprovalHref } from '../package-webhook-approval.ts'
import {
	packageWebhookEndpointInput,
	packageWebhookInput,
} from '#universal/package-access-mutations.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
export const loadPackageWebhooks = createServerFn({ method: 'GET' })
	.validator((input: { username: string; kodyId: string }) => {
		if (
			!input ||
			typeof input.username !== 'string' ||
			typeof input.kodyId !== 'string' ||
			!input.username ||
			!input.kodyId
		)
			throw notFound()
		return { username: input.username, kodyId: input.kodyId }
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest, setResponseHeader },
					{ getEnv },
					{ setAuthSessionSecret },
					{ readPackageWebhooksData },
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
							'../../src/app/handlers/package-webhooks.ts',
							() => import('../../src/app/handlers/package-webhooks.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				setResponseHeader('Cache-Control', 'no-store')
				const original = getRequest()
				const result = yield* legacy('readPackageWebhooksData', () =>
					readPackageWebhooksData(original, data, bindings),
				)

				if (result.status === 401)
					return yield* Effect.fail(redirect({ href: '/login' }))
				if (result.status === 404) return yield* Effect.fail(notFound())
				if (result.status === 403)
					return {
						ok: false,
						error: result.error,
					} satisfies PackageWebhooksDenied
				const payload = result.data
				return {
					...payload,
					webhooks: payload.webhooks.map((webhook) => ({
						...webhook,
						approvalUrl: packageWebhookApprovalHref({
							username: payload.username,
							kodyId: payload.kodyId,
							webhookName: webhook.name,
							approvalUrl: webhook.approvalUrl,
							endpointId: webhook.endpointId,
						}),
					})),
				}
			}),
		),
	)

export const mintPackageWebhook = createServerFn({ method: 'POST' })
	.validator(packageWebhookInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { mintPackageWebhook } = yield* loadServerModule(
					'../../src/app/handlers/package-webhooks.ts',
					() => import('../../src/app/handlers/package-webhooks.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return (yield* legacy('mintPackageWebhook', () =>
							mintPackageWebhook({
								request,
								env,
								params: { username: data.username, kodyId: data.kodyId },
								webhookName: data.webhookName,
								endpointId: data.endpointId,
								createInstance: data.createInstance,
								instanceLabel: data.instanceLabel,
							}),
						)).data
					}),
				)
			}),
		),
	)
export const rotatePackageWebhook = createServerFn({ method: 'POST' })
	.validator(packageWebhookInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { rotatePackageWebhook } = yield* loadServerModule(
					'../../src/app/handlers/package-webhooks.ts',
					() => import('../../src/app/handlers/package-webhooks.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return (yield* legacy('rotatePackageWebhook', () =>
							rotatePackageWebhook({
								request,
								env,
								params: { username: data.username, kodyId: data.kodyId },
								webhookName: data.webhookName,
								endpointId: data.endpointId,
								createInstance: data.createInstance,
								instanceLabel: data.instanceLabel,
							}),
						)).data
					}),
				)
			}),
		),
	)
export const revealPackageWebhook = createServerFn({ method: 'POST' })
	.validator(packageWebhookInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { revealPackageWebhook } = yield* loadServerModule(
					'../../src/app/handlers/package-webhooks.ts',
					() => import('../../src/app/handlers/package-webhooks.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return (yield* legacy('revealPackageWebhook', () =>
							revealPackageWebhook({
								request,
								env,
								params: { username: data.username, kodyId: data.kodyId },
								webhookName: data.webhookName,
								endpointId: data.endpointId,
								createInstance: data.createInstance,
								instanceLabel: data.instanceLabel,
							}),
						)).data
					}),
				)
			}),
		),
	)
export const removeOrphanedPackageWebhookEndpoint = createServerFn({
	method: 'POST',
})
	.validator(packageWebhookEndpointInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { removeOrphanedPackageWebhookEndpoint } =
					yield* loadServerModule(
						'../../src/app/handlers/package-webhooks.ts',
						() => import('../../src/app/handlers/package-webhooks.ts'),
					)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return (yield* legacy('removeOrphanedPackageWebhookEndpoint', () =>
							removeOrphanedPackageWebhookEndpoint({
								request,
								env,
								params: { username: data.username, kodyId: data.kodyId },
								endpointId: data.endpointId,
							}),
						)).data
					}),
				)
			}),
		),
	)
