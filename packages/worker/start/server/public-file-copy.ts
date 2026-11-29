// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
const source = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	rootId: fileIdSchema,
	token: z.string().regex(/^[a-f0-9]{64}$/),
	itemId: fileIdSchema,
})

export const preparePublicFileCopy = createServerFn({ method: 'POST' })
	.validator(source)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ loadOrgBindingForPerson },
					{ deriveRequestContext },
					{ websiteCapabilityContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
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
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const binding = yield* legacy('loadOrgBindingForPerson', () =>
							loadOrgBindingForPerson(
								context.env.APP_DB,
								context.user.mcpUser.userId,
							),
						)
						const scoped = deriveRequestContext({
							user: context.user.mcpUser,
							source: { kind: 'session' },
							orgBinding: binding,
						})
						const { prepareSharedCopy } = yield* loadServerModule(
							'../../src/files/shared-copy-service.ts',
							() => import('../../src/files/shared-copy-service.ts'),
						)
						return yield* legacy('prepareSharedCopy', () =>
							prepareSharedCopy(
								websiteCapabilityContext({
									...context,
									user: { ...context.user, request: scoped },
								}),
								data,
							),
						)
					}),
				)
			}),
		),
	)

export const copyPublicFileStep = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			ticket: z.string().max(200_000),
			index: z.number().int().min(0).max(127),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ loadOrgBindingForPerson },
					{ deriveRequestContext },
					{ websiteCapabilityContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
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
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const binding = yield* legacy('loadOrgBindingForPerson', () =>
							loadOrgBindingForPerson(
								context.env.APP_DB,
								context.user.mcpUser.userId,
							),
						)
						const request = deriveRequestContext({
							user: context.user.mcpUser,
							source: { kind: 'session' },
							orgBinding: binding,
						})
						const { copySharedItem } = yield* loadServerModule(
							'../../src/files/shared-copy-service.ts',
							() => import('../../src/files/shared-copy-service.ts'),
						)
						return yield* legacy('copySharedItem', () =>
							copySharedItem(
								websiteCapabilityContext({
									...context,
									user: { ...context.user, request: request },
								}),
								data,
							),
						)
					}),
				)
			}),
		),
	)
