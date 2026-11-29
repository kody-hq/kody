// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
export const acceptPendingInvite = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { acceptWebsiteInvite } = yield* loadServerModule(
					'../../src/app/handlers/account-invites.ts',
					() => import('../../src/app/handlers/account-invites.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return resultWithRedirect(
							requireOperationResult(
								yield* acceptWebsiteInvite({ ...context, inviteId: data.id }),
							),
						)
					}),
				)
			}),
		),
	)
export const declinePendingInvite = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { declineWebsiteInvite } = yield* loadServerModule(
					'../../src/app/handlers/account-invites.ts',
					() => import('../../src/app/handlers/account-invites.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return resultWithRedirect(
							requireOperationResult(
								yield* declineWebsiteInvite({ ...context, inviteId: data.id }),
							),
						)
					}),
				)
			}),
		),
	)
export const acceptPendingInviteLink = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { acceptWebsiteInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/org-invite-join.ts',
					() => import('../../src/app/handlers/org-invite-join.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return resultWithRedirect(
							requireOperationResult(
								yield* acceptWebsiteInviteLink({ ...context, linkId: data.id }),
							),
						)
					}),
				)
			}),
		),
	)
export const declinePendingInviteLink = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { declineWebsiteInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/org-invite-join.ts',
					() => import('../../src/app/handlers/org-invite-join.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return resultWithRedirect(
							requireOperationResult(
								yield* declineWebsiteInviteLink({
									...context,
									linkId: data.id,
								}),
							),
						)
					}),
				)
			}),
		),
	)
function resultWithRedirect(result: { ok: true }) {
	return {
		ok: true as const,
		redirectTo:
			'redirectTo' in result && typeof result.redirectTo === 'string'
				? result.redirectTo
				: undefined,
	}
}
