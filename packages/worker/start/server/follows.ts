// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { notFound, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import type { FollowOperationResult } from '#universal/follows.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const target = z.object({
	name: z.string().trim().min(1),
	kind: z.enum(['package', 'repo']),
})
const orgInput = z.object({ orgSlug })

export const loadOrgFollows = createServerFn({ method: 'GET' })
	.validator(orgInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ resolveOrgManagementAccess },
					{ loadOrgFollowsData },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'#app/org-management-access.ts',
							() => import('#app/org-management-access.ts'),
						),
						loadServerModule(
							'#app/follows-web.ts',
							() => import('#app/follows-web.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const context = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'follows',
					returnTo: `/@${encodeURIComponent(data.orgSlug)}/-/follows`,
				})
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						env: context.bindings,
						request: context.request,
						user: context.user,
						orgSlug: data.orgSlug,
						permission: 'org:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}
				return yield* legacy('loadOrgFollowsData', () =>
					loadOrgFollowsData({ env: context.bindings, org: access.org }),
				)
			}),
		),
	)

export const loadPackageFollow = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			username: z.string().trim().min(1),
			kodyId: z.string().trim().min(1),
			kind: z.enum(['package', 'repo']).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead, WebsiteAuthenticationError },
					{ loadPackageFollowState },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'#app/follows-web.ts',
							() => import('#app/follows-web.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* Effect.catch(
					withWebsiteRead({}, ({ env, user }) =>
						Effect.gen(function* () {
							const result = yield* legacy('loadPackageFollowState', () =>
								loadPackageFollowState({
									env,
									user,
									...data,
									kind: data.kind,
								}),
							)
							if (!result) return yield* Effect.fail(notFound())
							return result
						}),
					),
					(error: unknown) =>
						Effect.gen(function* () {
							if (error instanceof WebsiteAuthenticationError) {
								const redirectTo = `/@${encodeURIComponent(data.username)}/${encodeURIComponent(data.kodyId)}#follow`
								return yield* Effect.fail(
									redirect({
										href: `/login?${new URLSearchParams({ redirectTo })}`,
									}),
								)
							}
							return yield* Effect.fail(error)
						}),
				)
			}),
		),
	)

const write = Effect.fn('follows.write')(function* (
	orgSlug: string,
	operation: (context: {
		env: Env
		user: AuthenticatedAppUser
		org: { id: string }
	}) => Effect.Effect<FollowOperationResult, unknown>,
) {
	const [
		{ withWebsiteMutation },
		{ resolveOrgManagementAccess },
		{ followOperationStatus },
		{ setResponseStatus },
	] = yield* Effect.all(
		[
			loadServerModule(
				'./mutation-context.ts',
				() => import('./mutation-context.ts'),
			),
			loadServerModule(
				'#app/org-management-access.ts',
				() => import('#app/org-management-access.ts'),
			),
			loadServerModule(
				'#app/follows-web.ts',
				() => import('#app/follows-web.ts'),
			),
			loadServerModule(
				'@tanstack/react-start/server',
				() => import('@tanstack/react-start/server'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return yield* withWebsiteMutation({ scope: { orgSlug } }, (context) =>
		Effect.gen(function* () {
			const access = yield* legacy('resolveOrgManagementAccess', () =>
				resolveOrgManagementAccess({
					...context,
					orgSlug,
					permission: 'org:read',
				}),
			)
			if (!access.ok) {
				setResponseStatus(access.status)
				return yield* Effect.fail(
					access.status === 403
						? new PermissionDeniedError(access.error)
						: new Error(access.error),
				)
			}
			const result = yield* operation({ ...context, org: access.org })
			if (!result.ok) {
				setResponseStatus(followOperationStatus(result))
				return yield* Effect.fail(new Error(result.error))
			}
			return result
		}),
	)
})

export const followTarget = createServerFn({ method: 'POST' })
	.validator(
		target.extend({
			orgSlug,
			events: z.array(z.enum(['published', 'pushed'])).optional(),
		}),
	)
	.handler(({ data: { orgSlug, ...data } }) =>
		runEdge(
			Effect.gen(function* () {
				return yield* write(orgSlug, (context) =>
					Effect.gen(function* () {
						return yield* Effect.gen(function* () {
							const effectValue1 = yield* loadServerModule(
								'#app/follows-web.ts',
								() => import('#app/follows-web.ts'),
							)
							return yield* legacy('followOrgTarget', () =>
								effectValue1.followOrgTarget({
									...context,
									...data,
								}),
							)
						})
					}),
				)
			}),
		),
	)

export const resumeFollow = createServerFn({ method: 'POST' })
	.validator(orgInput.extend({ id: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				return yield* write(data.orgSlug, (context) =>
					Effect.gen(function* () {
						return yield* Effect.gen(function* () {
							const effectValue2 = yield* loadServerModule(
								'#app/follows-web.ts',
								() => import('#app/follows-web.ts'),
							)
							return yield* legacy('resumeOrgFollow', () =>
								effectValue2.resumeOrgFollow({
									...context,
									id: data.id,
								}),
							)
						})
					}),
				)
			}),
		),
	)

export const unfollowTarget = createServerFn({ method: 'POST' })
	.validator(
		z.union([
			orgInput.extend({ id: z.string().trim().min(1) }),
			target.extend({ orgSlug }),
		]),
	)
	.handler(({ data: { orgSlug, ...data } }) =>
		runEdge(
			Effect.gen(function* () {
				return yield* write(orgSlug, (context) =>
					Effect.gen(function* () {
						return yield* Effect.gen(function* () {
							const effectValue3 = yield* loadServerModule(
								'#app/follows-web.ts',
								() => import('#app/follows-web.ts'),
							)
							return yield* legacy('unfollowOrgTarget', () =>
								effectValue3.unfollowOrgTarget({
									...context,
									...data,
								}),
							)
						})
					}),
				)
			}),
		),
	)
