// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	fileStorageConfigSchema,
	fileStorageStatusSchema,
} from '#universal/file-storage.ts'
const scope = z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) })
export const readFileStorage = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead },
					{ websiteCapabilityContext },
					{ getFileStorage },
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
							'../../src/files/storage-settings.ts',
							() => import('../../src/files/storage-settings.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.map(
								legacy('getFileStorage', () =>
									getFileStorage(websiteCapabilityContext(context)),
								),
								(result) => fileStorageStatusSchema.parse(result),
							)
						}),
				)
			}),
		),
	)
export const readFileStorageCredentials = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead },
					{ websiteCapabilityContext },
					{ listFileStorageCredentialNames },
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
							'../../src/files/storage-settings.ts',
							() => import('../../src/files/storage-settings.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return yield* legacy('listFileStorageCredentialNames', () =>
								listFileStorageCredentialNames(
									websiteCapabilityContext(context),
								),
							)
						}),
				)
			}),
		),
	)
export const setFileStorage = createServerFn({ method: 'POST' })
	.validator(
		scope.extend({ configuration: fileStorageConfigSchema.nullable() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ websiteCapabilityContext },
					{ configureFileStorage },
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
							'../../src/files/storage-settings.ts',
							() => import('../../src/files/storage-settings.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.map(
								legacy('configureFileStorage', () =>
									configureFileStorage(
										websiteCapabilityContext(context),
										data.configuration,
									),
								),
								(result) => fileStorageStatusSchema.parse(result),
							)
						}),
				)
			}),
		),
	)
