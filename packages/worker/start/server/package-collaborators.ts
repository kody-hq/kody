// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import {
	packageAccessInput,
	grantPackageCollaboratorInput,
	revokePackageCollaboratorInput,
	createPackageCollaboratorInviteInput,
	revokePackageCollaboratorInviteInput,
} from '#universal/package-access-mutations.ts'
import type { PackageCollaboratorsLoaderData } from '#universal/package-collaborators.ts'
import { parseRouteInput } from './route-input.ts'
import type { z } from 'zod'

export const loadPackageCollaborators = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof packageAccessInput>) =>
		parseRouteInput(packageAccessInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead, WebsiteAuthenticationError },
					{ loadPackagePage, packagePageIsPrivate },
					{ readPackageCollaborators },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/package-page.ts',
							() => import('../../src/app/package-page.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/package-collaborators.ts',
							() => import('../../src/app/handlers/package-collaborators.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const href = `/@${encodeURIComponent(data.username)}/${encodeURIComponent(data.kodyId)}/collaborators`
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						return yield* withWebsiteRead({}, ({ request, env, user }) =>
							Effect.gen(function* () {
								const page = yield* legacy('loadPackagePage', () =>
									loadPackagePage({ env, request, ...data }),
								)
								if (page.kind === 'no_access') {
									const { packageNoAccessResult } = yield* loadServerModule(
										'./package-no-access.ts',
										() => import('./package-no-access.ts'),
									)
									return { ...packageNoAccessResult(page, href), payload: null }
								}
								if (page.kind === 'redirect')
									return yield* Effect.fail(
										redirect({
											href: `${page.to}/collaborators`,
											statusCode: 302,
										}),
									)
								if (
									page.kind !== 'page' ||
									!page.ownerPackage ||
									!page.viewerCanManageAccess
								)
									return yield* Effect.fail(notFound())
								const result = yield* legacy('readPackageCollaborators', () =>
									readPackageCollaborators({
										request,
										env,
										user,
										...data,
									}),
								)
								if (!result.data.ok) return yield* Effect.fail(notFound())
								const payload: PackageCollaboratorsLoaderData = {
									ok: true,
									shell: {
										username: page.username,
										kodyId: page.kodyId,
										name: page.ownerPackage.name,
										description: page.ownerPackage.description ?? '',
										isPrivate: packagePageIsPrivate(page),
										isListed: page.ownerPackage.hasCommunityListing === true,
										listingId: page.listing?.listing?.id ?? null,
										defaultBranch: page.listing?.listing?.defaultBranch ?? null,
										publishedCommit: page.ownerPackage.publishedCommit ?? null,
										ownerProfilePublic: page.ownerProfilePublic,
										viewerCanManage: page.viewerCanManage,
										viewerCanSeeConnectedPeople:
											page.viewerCanSeeConnectedPeople,
									},
									view: result.data,
								}
								return {
									kind: 'page' as const,
									payload,
									head: loadDocumentHead(
										'communityPackageCollaborators',
										href,
										{
											packageCollaborators: payload,
										},
									),
								}
							}),
						)
					}),
					(cause1) => {
						const error = Cause.squash(cause1)
						return Effect.gen(function* () {
							if (error instanceof WebsiteAuthenticationError)
								return yield* Effect.fail(
									redirect({
										href: `/login?redirectTo=${encodeURIComponent(href)}`,
									}),
								)
							return yield* Effect.fail(error)
						})
					},
				)
			}),
		),
	)
export const grantPackageCollaborator = createServerFn({ method: 'POST' })
	.validator(grantPackageCollaboratorInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { grantPackageCollaborator }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/package-collaborators.ts',
								() => import('../../src/app/handlers/package-collaborators.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						const result = yield* legacy('grantPackageCollaborator', () =>
							grantPackageCollaborator({
								request,
								env,
								user,
								...data,
							}),
						)
						if (!result.data.ok)
							return yield* Effect.fail(new Error(result.data.error))
						return result.data
					}),
				)
			}),
		),
	)
export const revokePackageCollaborator = createServerFn({ method: 'POST' })
	.validator(revokePackageCollaboratorInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { revokePackageCollaborator }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/package-collaborators.ts',
								() => import('../../src/app/handlers/package-collaborators.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						const result = yield* legacy('revokePackageCollaborator', () =>
							revokePackageCollaborator({
								request,
								env,
								user,
								...data,
							}),
						)
						if (!result.data.ok)
							return yield* Effect.fail(new Error(result.data.error))
						return result.data
					}),
				)
			}),
		),
	)

export const createPackageCollaboratorInvite = createServerFn({
	method: 'POST',
})
	.validator(createPackageCollaboratorInviteInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { createPackageCollaboratorInvite }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/package-collaborators.ts',
								() => import('../../src/app/handlers/package-collaborators.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'createPackageCollaboratorInvite',
							() =>
								createPackageCollaboratorInvite({
									request,
									env,
									user,
									...data,
								}),
						)
						if (!result.data.ok)
							return yield* Effect.fail(new Error(result.data.error))
						return result.data
					}),
				)
			}),
		),
	)

export const revokePackageCollaboratorInvite = createServerFn({
	method: 'POST',
})
	.validator(revokePackageCollaboratorInviteInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { revokePackageCollaboratorInvite }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/package-collaborators.ts',
								() => import('../../src/app/handlers/package-collaborators.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'revokePackageCollaboratorInvite',
							() =>
								revokePackageCollaboratorInvite({
									request,
									env,
									user,
									...data,
								}),
						)
						if (!result.data.ok)
							return yield* Effect.fail(new Error(result.data.error))
						return result.data
					}),
				)
			}),
		),
	)
