// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { PackageCredentialsLoaderData } from '#universal/package-credentials-page.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'
import type { AccountCredentialsResponse } from '#universal/credentials-list.ts'
import { parseRouteInput } from './route-input.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const segment = z
	.string()
	.min(1)
	.refine((value) => !/[\\/]/.test(value) && value !== '.' && value !== '..')
const searchEntries = z.array(z.tuple([z.string(), z.string()])).default([])

export const loadCredentialsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			credentialId: segment.optional(),
			create: z.boolean().default(false),
			search: searchEntries,
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountCredentialsData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-credentials-data',
							() => import('../../src/app/account-credentials-data'),
						),
						loadServerModule(
							'./document-head',
							() => import('./document-head'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname =
					routes.orgCredentials.href({ orgSlug: data.orgSlug }) +
					(data.create
						? '/new'
						: data.credentialId
							? `/${encodeURIComponent(data.credentialId)}`
							: '')
				const params = new URLSearchParams(data.search)
				const search = params.size ? `?${params}` : ''
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'credentials',
					returnTo: pathname + search,
				})
				const payload: AccountCredentialsResponse = yield* legacy(
					'loadAccountCredentialsData',
					() =>
						loadAccountCredentialsData({
							env: bindings,
							user,
							selectedId: data.create ? null : (data.credentialId ?? null),
						}),
				)
				return {
					payload,
					head: loadDocumentHead(
						data.create ? 'orgCredentialNew' : 'orgCredentials',
						pathname,
						undefined,
						search,
					),
				}
			}),
		),
	)

const credentialApprovalPageInput = z.object({
	orgSlug,
	kodyId: segment,
	proposal: searchEntries,
})

export const loadCredentialApprovalPage = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof credentialApprovalPageInput>) =>
		parseRouteInput(credentialApprovalPageInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ resolveCredentialApproval },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/credentials/credential-approval',
							() => import('../../src/credentials/credential-approval'),
						),
						loadServerModule(
							'./document-head',
							() => import('./document-head'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname =
					routes.communityPackage.href({
						username: data.orgSlug,
						kodyId: data.kodyId,
					}) + '/approve-credentials'
				const params = new URLSearchParams(data.proposal)
				const search = params.size ? `?${params}` : ''
				const { bindings, request, user } = yield* loadPersonalCollection(
					pathname + search,
				)
				const { loadPackagePage } = yield* loadServerModule(
					'../../src/app/package-page',
					() => import('../../src/app/package-page'),
				)
				const page = yield* legacy('loadPackagePage', () =>
					loadPackagePage({
						env: bindings,
						request,
						username: data.orgSlug,
						kodyId: data.kodyId,
					}),
				)
				if (page.kind === 'redirect')
					return yield* Effect.fail(
						redirect({
							href: `${page.to}/approve-credentials${search}`,
							statusCode: 302,
						}),
					)
				const { loadPackageMappingScopeForViewer } = yield* loadServerModule(
					'../../src/app/package-credentials-access.ts',
					() => import('../../src/app/package-credentials-access.ts'),
				)
				const { parseCredentialApprovalQuery } = yield* loadServerModule(
					'../../universal/credential-contracts.ts',
					() => import('../../universal/credential-contracts.ts'),
				)
				const scope = yield* legacy('loadPackageMappingScopeForViewer', () =>
					loadPackageMappingScopeForViewer({
						env: bindings,
						request,
						user,
						username: data.orgSlug,
						kodyId: data.kodyId,
					}),
				)
				if (!scope) return yield* Effect.fail(notFound())
				const { view } = yield* legacy('resolveCredentialApproval', () =>
					resolveCredentialApproval(
						scope,
						parseCredentialApprovalQuery(params),
					),
				)
				return {
					payload: { ok: true as const, view },
					head: loadDocumentHead(
						'communityPackageApproveCredentials',
						pathname,
						undefined,
						search,
					),
				}
			}),
		),
	)

const packageCredentialsPageInput = z.object({
	orgSlug,
	kodyId: segment,
	view: z.enum(['credentials', 'mappings', 'triggers']),
	search: searchEntries,
})

export const loadPackageCredentialsPage = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof packageCredentialsPageInput>) =>
		parseRouteInput(packageCredentialsPageInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ loadPackagePage, packagePageIsPrivate },
					{ buildPackageCredentialsView },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/package-page',
							() => import('../../src/app/package-page'),
						),
						loadServerModule(
							'../../src/credentials/package-credential-mappings',
							() => import('../../src/credentials/package-credential-mappings'),
						),
						loadServerModule(
							'./document-head',
							() => import('./document-head'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname =
					routes.communityPackage.href({
						username: data.orgSlug,
						kodyId: data.kodyId,
					}) + `/${data.view}`
				const searchParams = new URLSearchParams(data.search)
				const search = searchParams.size ? `?${searchParams}` : ''
				const { bindings, request, user } = yield* loadPersonalCollection(
					pathname + search,
				)
				const params = { username: data.orgSlug, kodyId: data.kodyId }
				const page = yield* legacy('loadPackagePage', () =>
					loadPackagePage({ env: bindings, request, ...params }),
				)
				if (page.kind === 'no_access') {
					const { packageNoAccessResult } = yield* loadServerModule(
						'./package-no-access.ts',
						() => import('./package-no-access.ts'),
					)
					return { ...packageNoAccessResult(page, pathname), payload: null }
				}
				const { loadPackageMappingScopeForViewer } = yield* loadServerModule(
					'../../src/app/package-credentials-access.ts',
					() => import('../../src/app/package-credentials-access.ts'),
				)
				const scope = yield* legacy('loadPackageMappingScopeForViewer', () =>
					loadPackageMappingScopeForViewer({
						env: bindings,
						request,
						user,
						...params,
					}),
				)
				if (page.kind === 'redirect')
					return yield* Effect.fail(
						redirect({
							href: `${page.to}/${data.view}${search}`,
							statusCode: 302,
						}),
					)
				if (page.kind !== 'page' || !page.ownerPackage || !page.viewerIsOwner)
					return yield* Effect.fail(notFound())
				const view = scope
					? yield* legacy('buildPackageCredentialsView', () =>
							buildPackageCredentialsView(scope),
						)
					: null
				const payload: PackageCredentialsLoaderData = {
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
						viewerCanManageAccess: page.viewerCanManageAccess,
						viewerCanSeeConnectedPeople: page.viewerCanSeeConnectedPeople,
					},
					view,
					viewError: view
						? null
						: 'You can read this package but not run it, so it has no credentials, mappings, or triggers for you. Ask an org owner for run access.',
				}
				return {
					kind: 'page' as const,
					payload,
					head: loadDocumentHead(
						'communityPackageCredentials',
						pathname,
						undefined,
						search,
					),
				}
			}),
		),
	)
