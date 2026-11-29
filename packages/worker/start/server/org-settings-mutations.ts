// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	sessionInsightsScopes,
	sessionOutcomes,
	sessionStuckKinds,
} from '#universal/session-analytics.ts'
const orgSlug = z.string().min(1)
export const updateOrganizationProfile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			displayName: z.string().optional(),
			slug: z.string().optional(),
			profileVisibility: z.enum(['public', 'private']).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { updateOrganizationProfile } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('updateOrganizationProfile', () =>
									updateOrganizationProfile({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const updateOrganizationMemberCreation = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug,
			packages: z.boolean().optional(),
			credentials: z.boolean().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { updateOrganizationMemberCreation } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('updateOrganizationMemberCreation', () =>
									updateOrganizationMemberCreation({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const updateOrganizationUsageWarnings = createServerFn({
	method: 'POST',
})
	.validator(z.object({ orgSlug, enabled: z.boolean() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { updateOrganizationUsageWarnings } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('updateOrganizationUsageWarnings', () =>
									updateOrganizationUsageWarnings({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const updateOrganizationSessionAnalytics = createServerFn({
	method: 'POST',
})
	.validator(z.object({ orgSlug, enabled: z.boolean() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { updateOrganizationSessionAnalytics } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('updateOrganizationSessionAnalytics', () =>
									updateOrganizationSessionAnalytics({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const deleteOrganization = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, confirmation: z.string() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteOrganization } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('deleteOrganization', () =>
									deleteOrganization({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const removeOrganizationPhoto = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { removeOrganizationPhoto } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('removeOrganizationPhoto', () =>
									removeOrganizationPhoto({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const addOrganizationDomain = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			hostname: z.string(),
			bindingKind: z.enum(['app', 'org']),
			packageId: z.string().optional(),
			sslMethod: z.enum(['txt', 'http']).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { addOrganizationDomain } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('addOrganizationDomain', () =>
									addOrganizationDomain({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const syncOrganizationDomain = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			hostname: z.string().optional(),
			id: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { syncOrganizationDomain } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('syncOrganizationDomain', () =>
									syncOrganizationDomain({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const deleteOrganizationDomain = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			hostname: z.string().optional(),
			id: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteOrganizationDomain } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('deleteOrganizationDomain', () =>
									deleteOrganizationDomain({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const saveOrganizationAvatar = createServerFn({ method: 'POST' })
	.validator((data: FormData) => {
		if (!(data instanceof FormData)) throw new Error('Invalid avatar form')
		orgSlug.parse(data.get('orgSlug'))
		return data
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const orgSlug = String(data.get('orgSlug'))
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { saveOrganizationPhoto } = yield* loadServerModule(
					'../../src/app/handlers/org-settings.ts',
					() => import('../../src/app/handlers/org-settings.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				const avatar = data.get('avatar')
				return yield* withWebsiteMutation({ scope: { orgSlug } }, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('saveOrganizationPhoto', () =>
								saveOrganizationPhoto({
									...context,
									orgSlug,
									avatar: avatar instanceof File ? avatar : null,
								}),
							),
						)
					}),
				)
			}),
		),
	)
export const deleteOrganizationSessionInsights = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug,
			scope: z.enum(sessionInsightsScopes),
			entry: z
				.object({
					categoryId: z.string(),
					outcome: z.enum(sessionOutcomes),
					stuckKind: z.enum(sessionStuckKinds).nullable(),
					stuckTool: z.string().nullable(),
				})
				.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteOrganizationSessionInsights } = yield* loadServerModule(
					'../../src/app/handlers/session-insights.ts',
					() => import('../../src/app/handlers/session-insights.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('deleteOrganizationSessionInsights', () =>
									deleteOrganizationSessionInsights({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
