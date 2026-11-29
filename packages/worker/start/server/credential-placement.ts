// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { credentialFillPlacementViewSchema } from '#universal/credential-fill-placement.ts'
import { placementApprovalParts } from '#universal/credential-placement-approval.ts'

export const saveCredentialPlacement = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			credentialId: z.string().min(1),
			placement: credentialFillPlacementViewSchema.nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setCredentialPlacement } = yield* loadServerModule(
					'#app/credential-placement-mutation.ts',
					() => import('#app/credential-placement-mutation.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'#app/operation-result.ts',
					() => import('#app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					({ env, user }) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setCredentialPlacement', () =>
									setCredentialPlacement({
										env,
										user,
										body: {
											credentialId: data.credentialId,
											placement: data.placement,
										},
									}),
								),
							)
						}),
				)
			}),
		),
	)

export const saveCredentialRequestProfile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			credentialId: z.string().min(1).max(100),
			profile: z.string().max(65000).nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setCredentialRequestProfile } = yield* loadServerModule(
					'#app/credential-placement-mutation.ts',
					() => import('#app/credential-placement-mutation.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'#app/operation-result.ts',
					() => import('#app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					({ env, user }) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setCredentialRequestProfile', () =>
									setCredentialRequestProfile({ env, user, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const approveCredentialPlacementRequest = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			names: z.array(z.string().min(1)).min(1).max(20),
			parts: z.array(z.enum(placementApprovalParts)).min(1),
			credentialId: z.string().min(1).max(200).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { approveCredentialPlacement } = yield* loadServerModule(
					'#app/credential-placement-approval.ts',
					() => import('#app/credential-placement-approval.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'#app/operation-result.ts',
					() => import('#app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					({ env, user }) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('approveCredentialPlacement', () =>
									approveCredentialPlacement({
										env,
										user,
										names: data.names,
										parts: data.parts,
										credentialId: data.credentialId ?? null,
									}),
								),
							)
						}),
				)
			}),
		),
	)
