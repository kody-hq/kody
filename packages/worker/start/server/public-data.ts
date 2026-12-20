import { profilePackageClientFilterParams } from '#universal/profile-search.ts'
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
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getEnv },
			{ getRequest },
			{ setAuthSessionSecret },
			{ loadCommunityIndexData },
			{ loadDocumentHead },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('../../src/app/env.ts'),
			import('@tanstack/react-start/server'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/community-data.ts'),
			import('./document-head.ts'),
		])
		const bindings = getEnv(env)
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		const request = getRequest()
		const community = await loadCommunityIndexData(bindings, request, data)
		return {
			data: community,
			head: loadDocumentHead('community', '/community'),
		}
	})

const profileInput = z.object({
	username: z.string().min(1),
	query: z.string(),
	limit: z.number().int().positive().max(100).optional(),
})

export const loadProfile = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof profileInput>) =>
		parseRouteInput(profileInput, data),
	)
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getEnv },
			{ getRequest, setResponseHeader },
			{ setAuthSessionSecret },
			{ loadProfileData },
			{ loadDocumentHead },
			{ toProfileShellLoaderData, toProfileListLoaderData },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('../../src/app/env.ts'),
			import('@tanstack/react-start/server'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/profile-data.ts'),
			import('./document-head.ts'),
			import('../../universal/loader-data.ts'),
		])
		const bindings = getEnv(env)
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		const request = getRequest()
		const path = `/@${encodeURIComponent(data.username)}`
		const searchParams = new URL(request.url).searchParams
		if (
			profilePackageClientFilterParams.some((param) => searchParams.has(param))
		) {
			setResponseHeader('X-Robots-Tag', 'noindex, follow')
		}
		const profile = await loadProfileData(
			bindings,
			request,
			data.username,
			undefined,
			{ query: data.query, limit: data.limit },
		)
		if (!profile) {
			const member = await loadMemberOrgHome(request, bindings, data.username)
			if (member?.setCookie) setResponseHeader('Set-Cookie', member.setCookie)
			const orgHome = member?.org
			if (!orgHome) throw notFound()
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
				? await loadMemberOrgHome(request, bindings, data.username)
				: null
		if (orgHome) {
			if (orgHome.setCookie) setResponseHeader('Set-Cookie', orgHome.setCookie)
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
	})

/**
 * The team org at `slug` when the signed-in viewer's switcher lists it.
 * The switcher's `personal` flag is viewer-relative (grant-only entries are
 * never personal), so personal-ness comes from the target org itself: a
 * personal workspace never falls back to an org home.
 */
async function loadMemberOrgHome(request: Request, env: Env, slug: string) {
	const [
		{ loadSessionViewer },
		{ listAccountOrganizationsForViewer },
		{ getOrgBySlug },
		{ isPersonalOrg },
	] = await Promise.all([
		import('../../src/app/session-info.ts'),
		import('../../src/app/account-organizations-data.ts'),
		import('../../src/orgs/repo.ts'),
		import('../../src/orgs/is-personal-org.ts'),
	])
	const { user, setCookie } = await loadSessionViewer(request, env)
	const organizations = user
		? await listAccountOrganizationsForViewer(env, user.mcpUser.userId)
		: []
	const listed =
		organizations.find(
			(candidate) => candidate.slug === slug && !candidate.personal,
		) ?? null
	const target = listed ? await getOrgBySlug(env.APP_DB, listed.slug) : null
	const org =
		target && !(await isPersonalOrg(env.APP_DB, target.id)) ? listed : null
	return { org, setCookie }
}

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
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getEnv },
			{ getRequest, setResponseHeader, setResponseStatus },
			{ setAuthSessionSecret },
			{ loadCommunityPackagePayload, loadCommunityDetailPayload },
			{ loadDocumentHead },
			{ resolvePackageListIconUrl },
			{ routes },
			{ redirect },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('../../src/app/env.ts'),
			import('@tanstack/react-start/server'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/community-package-payload.ts'),
			import('./document-head.ts'),
			import('../../universal/identity-icon-urls.ts'),
			import('../../universal/routes.ts'),
			import('@tanstack/react-router'),
		])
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
		if (data.listingId) {
			const { loadCommunityDetailData } =
				await import('../../src/app/community-data.ts')
			const { resolveCanonicalListingPath } =
				await import('../../src/app/community-package-route.ts')
			const detail = await loadCommunityDetailData(
				bindings,
				request,
				data.listingId,
				installOrg,
			)
			if (!detail?.listing) throw notFound()
			const canonical = await resolveCanonicalListingPath({
				env: bindings,
				listingId: data.listingId,
				ownerUsername: detail.listing.ownerUsername,
				kodyId: detail.listing.kodyId,
			})
			if (canonical) {
				setResponseHeader('Cache-Control', 'public, max-age=3600')
				throw redirect({
					href: canonical + (data.search ?? ''),
					statusCode: 301,
				})
			}
			loaded = await loadCommunityDetailPayload(
				bindings,
				request,
				data.listingId,
				detail,
			)
		} else
			loaded = await loadCommunityPackagePayload({
				env: bindings,
				request,
				username: data.username,
				kodyId: data.kodyId,
				installOrg,
				settings: data.page === 'settings',
			})
		if (loaded.kind === 'redirect') {
			const isPublic = loaded.shared
			setResponseHeader(
				'Cache-Control',
				isPublic ? 'public, max-age=3600' : 'private, no-store',
			)
			if (!isPublic) setResponseHeader('Vary', 'Cookie')
			throw redirect({
				href:
					loaded.to +
					(data.page === 'settings' ? '/settings' : '') +
					(data.search ?? ''),
				statusCode: isPublic ? 301 : 302,
			})
		}
		if (!data.listingId && data.page !== 'settings') {
			const { resolvePackagePageAppRedirect } =
				await import('../../src/app/package-page-app-redirect.ts')
			const appHref = resolvePackagePageAppRedirect({
				request,
				search: data.search,
				loaded,
			})
			if (appHref) {
				// Temporary and unshared so turning the setting off applies at once.
				setResponseHeader('Cache-Control', 'private, no-store')
				setResponseHeader('Vary', 'Cookie')
				throw redirect({ href: appHref, statusCode: 302, reloadDocument: true })
			}
		}
		if (loaded.kind === 'no_access') {
			const { packageNoAccessResult } = await import('./package-no-access.ts')
			return packageNoAccessResult(loaded, path)
		}
		if (loaded.kind === 'unauthorized') {
			setResponseStatus(401)
			return { kind: 'unauthorized' as const }
		}

		if (loaded.kind === 'not_found') throw notFound()
		const result: CommunityDetailApiPayload = loaded.data
		if (
			data.page === 'settings' &&
			(!result.viewerCanManage || !result.ownerPackage)
		)
			throw notFound()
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
			openMergeRequestCount: result.openMergeRequestCount,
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
	})
