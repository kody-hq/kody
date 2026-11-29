// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)

export const loadOrgAppMemberConnectionsFn = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug, appSlug: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteRead }, { loadOrgAppMemberConnections }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/org-member-connections.ts',
								() =>
									import('../../src/app/handlers/org-member-connections.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return yield* legacy('loadOrgAppMemberConnections', () =>
								loadOrgAppMemberConnections({
									...context,
									appSlug: data.appSlug,
								}),
							)
						}),
				)
			}),
		),
	)

export const revokeOrgAppMemberConnectionFn = createServerFn({
	method: 'POST',
})
	.validator(z.object({ orgSlug, credentialId: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokeOrgAppMemberConnection },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-member-connections.ts',
							() => import('../../src/app/handlers/org-member-connections.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('revokeOrgAppMemberConnection', () =>
									revokeOrgAppMemberConnection({
										...context,
										credentialId: data.credentialId,
									}),
								),
							)
						}),
				)
			}),
		),
	)
