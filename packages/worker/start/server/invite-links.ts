// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { packageAccessInput } from '#universal/package-access-mutations.ts'
import { parseRouteInput } from './route-input.ts'
const options = z.object({
	maxUses: z.union([z.string(), z.number()]).nullish(),
	expiresInDays: z.union([z.string(), z.number()]).nullish(),
	allowedEmailDomains: z.union([z.string(), z.array(z.string())]).optional(),
})
const orgScope = z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) })

export const createTeamInviteLink = createServerFn({ method: 'POST' })
	.validator(
		options.extend({
			orgSlug: orgScope.shape.orgSlug,
			teamId: z.string().trim().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { createTeamInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/org-teams-invite-links.ts',
					() => import('../../src/app/handlers/org-teams-invite-links.ts'),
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
								yield* legacy('createTeamInviteLink', () =>
									createTeamInviteLink({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const revokeTeamInviteLink = createServerFn({ method: 'POST' })
	.validator(orgScope.extend({ linkId: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { revokeTeamInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/org-teams-invite-links.ts',
					() => import('../../src/app/handlers/org-teams-invite-links.ts'),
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
								yield* legacy('revokeTeamInviteLink', () =>
									revokeTeamInviteLink({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const loadPackageInviteLinks = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof packageAccessInput>) =>
		parseRouteInput(packageAccessInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { readPackageInviteLinks } = yield* loadServerModule(
					'../../src/app/handlers/package-invite-links.ts',
					() => import('../../src/app/handlers/package-invite-links.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteRead({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('readPackageInviteLinks', () =>
								readPackageInviteLinks({
									...context,
									...data,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const createPackageInviteLink = createServerFn({ method: 'POST' })
	.validator(
		packageAccessInput.extend({
			...options.shape,
			preset: z.enum(['read', 'use', 'contribute', 'manage']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { createPackageInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/package-invite-links.ts',
					() => import('../../src/app/handlers/package-invite-links.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('createPackageInviteLink', () =>
								createPackageInviteLink({
									...context,
									...data,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const revokePackageInviteLink = createServerFn({ method: 'POST' })
	.validator(packageAccessInput.extend({ linkId: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { revokePackageInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/package-invite-links.ts',
					() => import('../../src/app/handlers/package-invite-links.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('revokePackageInviteLink', () =>
								revokePackageInviteLink({
									...context,
									...data,
								}),
							),
						)
					}),
				)
			}),
		),
	)
