// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	type CommunityInstallHandlerResult,
	unwrapCommunityInstallHandlerResult,
} from './community-install-server-result.ts'

const runCommunityInstallMutation = Effect.fn(
	'community-mutations.runCommunityInstallMutation',
)(function* (
	run: () => Effect.Effect<CommunityInstallHandlerResult, unknown>,
): Effect.fn.Return<
	ReturnType<typeof unwrapCommunityInstallHandlerResult>,
	unknown
> {
	const { setResponseStatus } = yield* loadServerModule(
		'@tanstack/react-start/server',
		() => import('@tanstack/react-start/server'),
	)
	const result = yield* run()
	setResponseStatus(result.status)
	return unwrapCommunityInstallHandlerResult(result)
})

export const forkReadablePackage = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			username: z.string().min(1),
			kodyId: z.string().min(1),
			org: z.string().min(1).nullable().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request, user }) =>
					Effect.gen(function* () {
						return yield* runCommunityInstallMutation(() =>
							Effect.gen(function* () {
								const { installWebsitePrivatePackageFork } =
									yield* loadServerModule(
										'../../src/app/handlers/community-install.ts',
										() => import('../../src/app/handlers/community-install.ts'),
									)
								return yield* legacy('installWebsitePrivatePackageFork', () =>
									installWebsitePrivatePackageFork({
										env,
										request,
										user,
										ownerHandle: data.username,
										kodyId: data.kodyId,
										body: data.org ? { org: data.org } : {},
									}),
								)
							}),
						)
					}),
				)
			}),
		),
	)

export const installCommunityPackage = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			listingId: z.string().min(1),
			acknowledged: z.literal(true),
			org: z.string().min(1).nullable().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request, user }) =>
					Effect.gen(function* () {
						return yield* runCommunityInstallMutation(() =>
							Effect.gen(function* () {
								const { installWebsiteCommunityPackage } =
									yield* loadServerModule(
										'../../src/app/handlers/community-install.ts',
										() => import('../../src/app/handlers/community-install.ts'),
									)
								return yield* legacy('installWebsiteCommunityPackage', () =>
									installWebsiteCommunityPackage({
										env,
										request,
										user,
										listingId: data.listingId,
										body: {
											acknowledged: data.acknowledged,
											...(data.org ? { org: data.org } : {}),
										},
									}),
								)
							}),
						)
					}),
				)
			}),
		),
	)
export const featureCommunityPackage = createServerFn({ method: 'POST' })
	.validator(z.object({ listingId: z.string().min(1), featured: z.boolean() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						const { featureWebsiteCommunityPackage } = yield* loadServerModule(
							'../../src/app/handlers/community-feature.ts',
							() => import('../../src/app/handlers/community-feature.ts'),
						)
						return (yield* legacy('featureWebsiteCommunityPackage', () =>
							featureWebsiteCommunityPackage({
								env,
								request,
								listingId: data.listingId,
								body: { featured: data.featured },
							}),
						)).data
					}),
				)
			}),
		),
	)
export const reportCommunityPackage = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			listingId: z.string().min(1),
			reason: z.string().trim().min(1).max(2000),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, user }) =>
					Effect.gen(function* () {
						const { reportWebsiteCommunityPackage } = yield* loadServerModule(
							'../../src/app/handlers/community-detail.ts',
							() => import('../../src/app/handlers/community-detail.ts'),
						)
						return (yield* legacy('reportWebsiteCommunityPackage', () =>
							reportWebsiteCommunityPackage({
								env,
								user,
								listingId: data.listingId,
								body: { reason: data.reason },
							}),
						)).data
					}),
				)
			}),
		),
	)
export const loadCommunityForkState = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			listingId: z.string().min(1),
			org: z.string().min(1).nullable().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead, WebsiteAuthenticationError } =
					yield* loadServerModule(
						'./mutation-context.ts',
						() => import('./mutation-context.ts'),
					)
				return yield* Effect.catch(
					withWebsiteRead({}, ({ env, request, user }) =>
						Effect.gen(function* () {
							const { loadWebsiteCommunityForkState } = yield* loadServerModule(
								'../../src/app/handlers/community-fork-state.ts',
								() => import('../../src/app/handlers/community-fork-state.ts'),
							)
							const { resolveCommunityInstallOwner } = yield* loadServerModule(
								'../../src/app/community-install-org.ts',
								() => import('../../src/app/community-install-org.ts'),
							)
							const owner = yield* legacy('resolveCommunityInstallOwner', () =>
								resolveCommunityInstallOwner({
									env,
									request,
									user,
									orgSlug: data.org,
								}),
							)
							// The picker only offers orgs that pass; a stale one reads as none.
							if (!owner.ok) return { state: 'none' as const }
							return yield* legacy('loadWebsiteCommunityForkState', () =>
								loadWebsiteCommunityForkState({
									env,
									user,
									listingId: data.listingId,
									ownerId: owner.ownerId,
								}),
							)
						}),
					),
					(error: unknown) =>
						Effect.gen(function* () {
							// Signed-out viewers have no fork; the button already links to login.
							if (error instanceof WebsiteAuthenticationError)
								return { state: 'none' as const }
							return yield* Effect.fail(error)
						}),
				)
			}),
		),
	)
/**
 * Orgs the viewer may fork a community package into (personal first). Same
 * `package:create` filter as the new-repository owner picker.
 */
export const loadCommunityInstallOrgs = createServerFn({ method: 'GET' })
	.validator(z.object({}).optional())
	.handler(() =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead, WebsiteAuthenticationError } =
					yield* loadServerModule(
						'./mutation-context.ts',
						() => import('./mutation-context.ts'),
					)
				return yield* Effect.catch(
					withWebsiteRead({}, ({ env, request, user }) =>
						Effect.gen(function* () {
							const { loadRepositoryCreateOptions } = yield* loadServerModule(
								'../../src/app/handlers/repository-create.ts',
								() => import('../../src/app/handlers/repository-create.ts'),
							)
							const { owners } = yield* legacy(
								'loadRepositoryCreateOptions',
								() =>
									loadRepositoryCreateOptions({
										env,
										request,
										user,
									}),
							)
							return { owners }
						}),
					),
					(error: unknown) =>
						Effect.gen(function* () {
							if (error instanceof WebsiteAuthenticationError)
								return { owners: [] }
							return yield* Effect.fail(error)
						}),
				)
			}),
		),
	)
