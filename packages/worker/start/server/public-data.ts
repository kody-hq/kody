// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { CommunityDetailApiPayload } from '../community-types.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'
import { parseRouteInput } from './route-input.ts'

import { z } from 'zod'

export const loadCommunity = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			query: z.string(),
			sort: z.string().nullable(),
			category: z.string().nullable(),
			limit: z.number().int().positive().max(100),
			installOrg: z.string().nullable().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest },
					{ setAuthSessionSecret },
					{ loadCommunityIndexData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/community-data.ts',
							() => import('../../src/app/community-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const request = getRequest()
				const community = yield* legacy('loadCommunityIndexData', () =>
					loadCommunityIndexData(bindings, request, data),
				)
				return {
					data: community,
					head: loadDocumentHead('community', '/community'),
				}
			}),
		),
	)

const profileInput = z.object({
	username: z.string().min(1),
	query: z.string(),
	limit: z.number().int().positive().max(100).optional(),
})

export const loadProfile = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof profileInput>) =>
		parseRouteInput(profileInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ loadProfileData },
					{ loadDocumentHead },
					{ toProfileShellLoaderData, toProfileListLoaderData },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/profile-data.ts',
							() => import('../../src/app/profile-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'../../universal/loader-data.ts',
							() => import('../../universal/loader-data.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const request = getRequest()
				const path = `/@${encodeURIComponent(data.username)}`
				const profile = yield* legacy('loadProfileData', () =>
					loadProfileData(bindings, request, data.username, undefined, {
						query: data.query,
						limit: data.limit,
					}),
				)
				if (!profile) {
					const member = yield* loadMemberOrgHome(
						request,
						bindings,
						data.username,
					)
					if (member?.setCookie)
						setResponseHeader('Set-Cookie', member.setCookie)
					const orgHome = member?.org
					if (!orgHome) return yield* Effect.fail(notFound())
					setResponseHeader('Cache-Control', 'no-store')
					return {
						data: null,
						orgHome,
						head: {
							...loadDocumentHead('profile', path),
							title: orgHome.displayName || `@${orgHome.slug}`,
						},
					}
				}
				// A public team org page is the same for everyone; a member also gets
				// the link to the org home, so their copy is viewer-specific.
				const orgHome =
					profile.ownerKind === 'org' && profile.loggedIn
						? yield* loadMemberOrgHome(request, bindings, data.username)
						: null
				if (orgHome) {
					if (orgHome.setCookie)
						setResponseHeader('Set-Cookie', orgHome.setCookie)
					setResponseHeader('Cache-Control', 'no-store')
				}
				return {
					data: profile,
					orgHome: orgHome?.org ?? null,
					head: loadDocumentHead('profile', path, {
						profileShell: toProfileShellLoaderData(profile),
						profileList: toProfileListLoaderData(profile),
					}),
				}
			}),
		),
	)

/** The team org at `slug` when the signed-in viewer's switcher lists it. */
const loadMemberOrgHome = Effect.fn('public-data.loadMemberOrgHome')(function* (
	request: Request,
	env: Env,
	slug: string,
) {
	const { loadSessionInfo } = yield* loadServerModule(
		'../../src/app/session-info.ts',
		() => import('../../src/app/session-info.ts'),
	)
	const { session, setCookie } = yield* legacy('loadSessionInfo', () =>
		loadSessionInfo(request, env),
	)
	const org =
		session?.organizations.find(
			(candidate) => candidate.slug === slug && !candidate.personal,
		) ?? null
	return { org, setCookie }
})

export const loadPackage = createServerFn({ method: 'GET' })
	.validator(
		(data: {
			username: string
			kodyId: string
			page?: 'settings'
			listingId?: string
			search?: string
		}) => {
			if (
				!data ||
				typeof data !== 'object' ||
				(data.page !== undefined && data.page !== 'settings') ||
				(data.listingId !== undefined &&
					(typeof data.listingId !== 'string' || !data.listingId)) ||
				(data.search !== undefined &&
					(typeof data.search !== 'string' ||
						(data.search !== '' && !data.search.startsWith('?')))) ||
				typeof data.username !== 'string' ||
				typeof data.kodyId !== 'string' ||
				(!data.listingId && (!data.username || !data.kodyId))
			)
				throw notFound()
			return data
		},
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader, setResponseStatus },
					{ setAuthSessionSecret },
					{ loadCommunityPackagePayload, loadCommunityDetailPayload },
					{ loadDocumentHead },
					{ loadSessionInfo },
					{ resolvePackageListIconUrl },
					{ routes },
					{ redirect },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/community-package-payload.ts',
							() => import('../../src/app/community-package-payload.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'../../src/app/session-info.ts',
							() => import('../../src/app/session-info.ts'),
						),
						loadServerModule(
							'../../universal/identity-icon-urls.ts',
							() => import('../../universal/identity-icon-urls.ts'),
						),
						loadServerModule(
							'../../universal/routes.ts',
							() => import('../../universal/routes.ts'),
						),
						loadServerModule(
							'@tanstack/react-router',
							() => import('@tanstack/react-router'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const original = getRequest()
				const path = data.listingId
					? routes.communityDetail.href({ listingId: data.listingId })
					: data.page === 'settings'
						? routes.communityPackageSettings.href(data)
						: routes.communityPackage.href(data)
				const request = original
				const installOrg =
					new URLSearchParams(data.search ?? '').get('org')?.trim() || null
				let loaded:
					| Awaited<ReturnType<typeof loadCommunityPackagePayload>>
					| Awaited<ReturnType<typeof loadCommunityDetailPayload>>
				const { listingId } = data
				if (listingId) {
					const { loadCommunityDetailData } = yield* loadServerModule(
						'../../src/app/community-data.ts',
						() => import('../../src/app/community-data.ts'),
					)
					const { resolveCanonicalListingPath } = yield* loadServerModule(
						'../../src/app/community-package-route.ts',
						() => import('../../src/app/community-package-route.ts'),
					)
					const detail = yield* legacy('loadCommunityDetailData', () =>
						loadCommunityDetailData(bindings, request, listingId, installOrg),
					)
					const listing = detail?.listing
					if (!listing) return yield* Effect.fail(notFound())
					const canonical = yield* legacy('resolveCanonicalListingPath', () =>
						resolveCanonicalListingPath({
							env: bindings,
							listingId,
							ownerUsername: listing.ownerUsername,
							kodyId: listing.kodyId,
						}),
					)
					if (canonical) {
						setResponseHeader('Cache-Control', 'public, max-age=3600')
						return yield* Effect.fail(
							redirect({
								href: canonical + (data.search ?? ''),
								statusCode: 301,
							}),
						)
					}
					loaded = yield* legacy('loadCommunityDetailPayload', () =>
						loadCommunityDetailPayload(bindings, request, listingId, detail),
					)
				} else
					loaded = yield* legacy('loadCommunityPackagePayload', () =>
						loadCommunityPackagePayload({
							env: bindings,
							request,
							username: data.username,
							kodyId: data.kodyId,
							installOrg,
						}),
					)
				if (loaded.kind === 'redirect') {
					const isPublic = loaded.shared
					setResponseHeader(
						'Cache-Control',
						isPublic ? 'public, max-age=3600' : 'private, no-store',
					)
					if (!isPublic) setResponseHeader('Vary', 'Cookie')
					return yield* Effect.fail(
						redirect({
							href:
								loaded.to +
								(data.page === 'settings' ? '/settings' : '') +
								(data.search ?? ''),
							statusCode: isPublic ? 301 : 302,
						}),
					)
				}
				if (loaded.kind === 'no_access') {
					const { packageNoAccessResult } = yield* loadServerModule(
						'./package-no-access.ts',
						() => import('./package-no-access.ts'),
					)
					return packageNoAccessResult(loaded, path)
				}
				if (loaded.kind === 'unauthorized') {
					setResponseStatus(401)
					return { kind: 'unauthorized' as const }
				}

				if (loaded.kind === 'not_found') return yield* Effect.fail(notFound())
				const result: CommunityDetailApiPayload = loaded.data
				if (
					data.page === 'settings' &&
					(!result.viewerCanManage || !result.ownerPackage)
				)
					return yield* Effect.fail(notFound())
				const { session, setCookie } = yield* legacy('loadSessionInfo', () =>
					loadSessionInfo(request, bindings),
				)
				if (setCookie) setResponseHeader('Set-Cookie', setCookie)
				const listing = result.listing
				const description =
					listing?.description ?? result.ownerPackage?.description ?? ''
				const header = {
					listing,
					username: result.username,
					kodyId: result.kodyId,
					description,
					isPrivate: result.isPrivate,
					ownerProfilePublic: result.ownerProfilePublic,
					viewerIsOwner: result.viewerIsOwner,
					viewerCanManage: result.viewerCanManage,
					viewerCanManageAccess: result.viewerCanManageAccess,
					viewerCanSeeConnectedPeople: result.viewerCanSeeConnectedPeople,
					hasPackage: result.hasPackage,
					packageShaped: result.packageShaped === true,
					repoActions: result.repoActions ?? null,
					iconUrl:
						listing?.iconUrl ??
						resolvePackageListIconUrl({
							username: result.username,
							kodyId: result.kodyId,
							listingId: null,
							listingIconCommit: null,
							publishedCommit: result.ownerPackage?.publishedCommit ?? null,
						}),
				}
				const shell = {
					...result,
					listingId: listing?.id ?? null,
					name: listing?.name ?? `@${result.username}/${result.kodyId}`,
					description,
					trusted: listing?.trusted ?? false,
					featured: listing?.featured ?? false,
					hasAgentsDocs: result.hasAgentsDocs ?? false,
					imageBaseHref: result.imageBaseHref ?? null,
				}
				return {
					kind: 'page' as const,
					data: result,
					header,
					session,
					head: loadDocumentHead(
						data.page === 'settings'
							? 'communityPackageSettings'
							: data.listingId
								? 'communityDetail'
								: 'communityPackage',
						path,
						{ communityDetailShell: shell },
					),
				}
			}),
		),
	)
