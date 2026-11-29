// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
export const joinOrganization = createServerFn({ method: 'POST' })
	.validator(z.string().trim().min(1))
	.handler(({ data: token }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const { joinWebsiteOrganization } = yield* loadServerModule(
							'../../src/app/handlers/org-invite-join.ts',
							() => import('../../src/app/handlers/org-invite-join.ts'),
						)
						const result = yield* legacy('joinWebsiteOrganization', () =>
							joinWebsiteOrganization({ ...context, token }),
						)
						if (!result.data.ok)
							return yield* Effect.fail(new Error(result.data.error))
						return {
							alreadyMember: result.data.alreadyMember,
							redirectTo: result.data.redirectTo,
						}
					}),
				)
			}),
		),
	)

export const declineOrganizationInvite = createServerFn({ method: 'POST' })
	.validator(z.string().trim().min(1))
	.handler(({ data: token }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { declineWebsiteOrganizationInvite } = yield* loadServerModule(
					'../../src/app/handlers/org-invite-join.ts',
					() => import('../../src/app/handlers/org-invite-join.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('declineWebsiteOrganizationInvite', () =>
								declineWebsiteOrganizationInvite({ ...context, token }),
							),
						)
					}),
				)
			}),
		),
	)
