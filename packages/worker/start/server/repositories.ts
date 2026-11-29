// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { routes } from '#universal/routes.ts'
import { repositoryNameMaxLength } from '#universal/repository-create.ts'

const orgSlugSchema = z.string().regex(/^[a-zA-Z0-9_-]+$/)

export const loadRepositoryCreatePage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: orgSlugSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadRepositoryCreateOptions },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/repository-create.ts',
							() => import('../../src/app/handlers/repository-create.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = routes.orgRepositoryNew.href({ orgSlug: data.orgSlug })
				const { bindings, request, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'repositories',
					returnTo: pathname,
				})
				const payload = yield* legacy('loadRepositoryCreateOptions', () =>
					loadRepositoryCreateOptions({
						env: bindings,
						request,
						user,
					}),
				)
				return {
					payload,
					head: loadDocumentHead('orgRepositoryNew', pathname),
				}
			}),
		),
	)

export const createRepository = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			ownerSlug: orgSlugSchema,
			name: z.string().max(repositoryNameMaxLength * 2),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { createWebsiteRepository }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/repository-create.ts',
								() => import('../../src/app/handlers/repository-create.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return yield* legacy('createWebsiteRepository', () =>
							createWebsiteRepository({ ...context, ...data }),
						)
					}),
				)
			}),
		),
	)
