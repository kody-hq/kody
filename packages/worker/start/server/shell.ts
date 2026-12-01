import { normalizeDeploySkewBuildId } from '#universal/deploy-skew.ts'
import { buildSsrSentryClientConfig } from '#universal/sentry-config.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'
import {
	isOrgOwnedAccountSection,
	type OrgOwnedAccountSection,
} from '#universal/org-pages.ts'

/** Fresh foreground verification, without presentation or feature-flag reads. */
export const verifySession = createServerFn({ method: 'GET' })
	.validator(
		(
			data: { orgSlug: string; section?: OrgOwnedAccountSection } | undefined,
		) => {
			if (
				data !== undefined &&
				(typeof data.orgSlug !== 'string' ||
					!/^[a-zA-Z0-9_-]+$/.test(data.orgSlug) ||
					(data.section !== undefined &&
						!isOrgOwnedAccountSection(data.section)))
			)
				throw new Error('Invalid verification scope')
			return data
		},
	)
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getRequest },
			{ loadResolvedRequestAuth },
			{ setAuthSessionSecret },
			{ getEnv },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('../../src/app/request-auth-cache.ts'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/env.ts'),
		])
		setAuthSessionSecret(getEnv(env).COOKIE_SECRET)
		const original = getRequest()
		const { user } = await loadResolvedRequestAuth(original, env)
		if (data && user && !user.accountSuspended && !user.accountDeleting) {
			const [{ loadOrgBindingForSlug }, { orgSectionDenial }] =
				await Promise.all([
					import('#worker/orgs/repo.ts'),
					import('../../src/app/org-request-binding.ts'),
				])
			const binding = await loadOrgBindingForSlug(
				env.APP_DB,
				user.mcpUser.userId,
				data.orgSlug,
			)
			if (!binding || (data.section && orgSectionDenial(binding, data.section)))
				throw notFound()
		}
		return {
			actorKey:
				user && !user.accountSuspended && !user.accountDeleting
					? user.mcpUser.userId
					: null,
		}
	})

export const loadShell = createServerFn({ method: 'GET' })
	.validator((data: { pathname: string; search: string }) => {
		if (
			!data ||
			typeof data.pathname !== 'string' ||
			!data.pathname.startsWith('/') ||
			data.pathname.startsWith('//') ||
			data.pathname.includes('\\') ||
			typeof data.search !== 'string' ||
			(data.search !== '' && !data.search.startsWith('?'))
		)
			throw new Error('Invalid page location')
		return data
	})
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getRequest, setResponseHeader },
			{ loadSessionInfo },
			{ loadResolvedRequestAuth },
			{ setAuthSessionSecret },
			{ getEnv },
			{ getCanonicalAppBaseUrl },
			{ loadYoutubeWatchLoaderData },
			{ parseYoutubeWatchSearch },
			{ recordServerTiming },
			{ loadBlackFridayBanner },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('../../src/app/session-info.ts'),
			import('../../src/app/request-auth-cache.ts'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/env.ts'),
			import('../../src/app-base-url.ts'),
			import('../../src/app/youtube-watch-ssr.ts'),
			import('../../universal/youtube-watch.ts'),
			import('../../src/request-context.ts'),
			import('../campaigns/black-friday-2026/server.ts'),
		])
		const appEnv = getEnv(env)
		setAuthSessionSecret(appEnv.COOKIE_SECRET)
		const request = getRequest()
		const [{ session, setCookie }, resolvedAuth] = await Promise.all([
			recordServerTiming(
				'session',
				() => loadSessionInfo(request, env, data.pathname),
				request,
			),
			loadResolvedRequestAuth(request, env),
		])
		if (setCookie) setResponseHeader('Set-Cookie', setCookie)
		const [youtubeWatch, blackFridayBanner] = await Promise.all([
			loadYoutubeWatchLoaderData({
				env,
				loadPlaylists: parseYoutubeWatchSearch(data.search) !== null,
			}),
			loadBlackFridayBanner({
				env,
				user: session ? resolvedAuth.user : null,
				organizations: session?.organizations ?? null,
				now: new Date(),
			}),
		])
		return {
			actorKey:
				session && resolvedAuth.user ? resolvedAuth.user.mcpUser.userId : null,
			session,
			buildId: normalizeDeploySkewBuildId(appEnv.APP_COMMIT_SHA),
			sentryConfig: buildSsrSentryClientConfig({
				dsn: appEnv.SENTRY_DSN,
				environment: appEnv.SENTRY_ENVIRONMENT,
				release: appEnv.APP_COMMIT_SHA,
				localDev: appEnv.WRANGLER_IS_LOCAL_DEV === 'true',
			}),
			fathomSiteId: appEnv.FATHOM_SITE_ID?.trim() || null,
			youtubeWatch,
			blackFridayBanner,
			canonicalOrigin: getCanonicalAppBaseUrl({
				env: appEnv,
				requestUrl: request.url,
			}),
		}
	})
