// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import {
	packageAppConnectedPeopleInput,
	revokePackageAppConnectedPersonInput,
} from '#universal/package-access-mutations.ts'
import {
	packageAppConnectedPeopleHref,
	type PackageAppConnectedPeopleLoaderData,
} from '#universal/package-app-connected-people.ts'
import { parseRouteInput } from './route-input.ts'
import type { z } from 'zod'

export const loadPackageAppConnectedPeople = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof packageAppConnectedPeopleInput>) =>
		parseRouteInput(packageAppConnectedPeopleInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead, WebsiteAuthenticationError },
					{ loadPackagePage, packagePageIsPrivate },
					{ readPackageAppConnectedPeople },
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
							'../../src/app/handlers/package-app-connected-people.ts',
							() =>
								import('../../src/app/handlers/package-app-connected-people.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const href = packageAppConnectedPeopleHref(data)
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						return yield* withWebsiteRead({}, ({ request, env, user }) =>
							Effect.gen(function* () {
								const page = yield* legacy('loadPackagePage', () =>
									loadPackagePage({
										env,
										request,
										username: data.username,
										kodyId: data.kodyId,
									}),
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
											href: `${page.to}/connected-people`,
											statusCode: 302,
										}),
									)
								if (
									page.kind !== 'page' ||
									!page.ownerPackage ||
									!page.viewerCanSeeConnectedPeople
								)
									return yield* Effect.fail(notFound())
								const result = yield* legacy(
									'readPackageAppConnectedPeople',
									() =>
										readPackageAppConnectedPeople({
											request,
											env,
											user,
											...data,
										}),
								)
								if (!result.data.ok) return yield* Effect.fail(notFound())
								const payload: PackageAppConnectedPeopleLoaderData = {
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
										viewerIsOwner: page.viewerIsOwner,
										viewerCanManage: page.viewerCanManage,
										viewerCanManageAccess: page.viewerCanManageAccess,
									},
									view: result.data,
								}
								return {
									kind: 'page' as const,
									payload,
									head: loadDocumentHead(
										'communityPackageConnectedPeople',
										href,
										{
											packageAppConnectedPeople: payload,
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

export const revokePackageAppConnectedPerson = createServerFn({
	method: 'POST',
})
	.validator(revokePackageAppConnectedPersonInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokePackageAppConnectedPersonForOwner },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/package-app-connected-people.ts',
							() =>
								import('../../src/app/handlers/package-app-connected-people.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'revokePackageAppConnectedPersonForOwner',
							() =>
								revokePackageAppConnectedPersonForOwner({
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
