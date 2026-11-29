// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
const scope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	rootId: fileIdSchema,
	token: z.string().regex(/^[a-f0-9]{64}$/),
	itemId: fileIdSchema.optional(),
})
export const loadPublicFile = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ getStartRequestEnv },
					{ publicFileScope },
					{ setResponseHeader },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./request-env.ts',
							() => import('./request-env.ts'),
						),
						loadServerModule(
							'../../src/files/public-links.ts',
							() => import('../../src/files/public-links.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				setResponseHeader('Cache-Control', 'private, no-store')
				setResponseHeader('Referrer-Policy', 'no-referrer')
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						const result = yield* legacy('publicFileScope', () =>
							publicFileScope(
								getStartRequestEnv(),
								data.orgSlug,
								data.rootId,
								data.token,
								data.itemId,
							),
						)
						const file = result.file
						return {
							ok: true as const,
							file: {
								id: file.id,
								name: file.name,
								mediaType: file.mediaType,
								encoding: file.encoding,
								content: file.encoding === 'base64' ? '' : file.content,
							},
							files: result.files,
						}
					}),
					() =>
						Effect.sync(() => {
							return { ok: false as const }
						}),
				)
			}),
		),
	)
export const setFilePublicLink = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: scope.shape.orgSlug,
			fileId: fileIdSchema,
			enabled: z.boolean(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ websiteCapabilityContext },
					{ changeFilePublicLink },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
						loadServerModule(
							'../../src/files/public-links.ts',
							() => import('../../src/files/public-links.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* legacy('changeFilePublicLink', () =>
								changeFilePublicLink(
									websiteCapabilityContext(context),
									data.fileId,
									data.enabled,
								),
							)
						}),
				)
			}),
		),
	)
