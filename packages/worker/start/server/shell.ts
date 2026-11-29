// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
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
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest },
					{ loadResolvedRequestAuth },
					{ setAuthSessionSecret },
					{ getEnv },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/request-auth-cache.ts',
							() => import('../../src/app/request-auth-cache.ts'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				setAuthSessionSecret(getEnv(env).COOKIE_SECRET)
				const original = getRequest()
				const { user } = yield* loadResolvedRequestAuth(original, env)
				if (data && user && !user.accountSuspended && !user.accountDeleting) {
					const [{ loadOrgBindingForSlug }, { orgSectionDenial }] =
						yield* Effect.all(
							[
								loadServerModule(
									'#worker/orgs/repo.ts',
									() => import('#worker/orgs/repo.ts'),
								),
								loadServerModule(
									'../../src/app/org-request-binding.ts',
									() => import('../../src/app/org-request-binding.ts'),
								),
							],
							{ concurrency: 'unbounded' },
						)
					const binding = yield* loadOrgBindingForSlug(
						env.APP_DB,
						user.mcpUser.userId,
						data.orgSlug,
					)
					if (
						!binding ||
						(data.section && orgSectionDenial(binding, data.section))
					)
						return yield* Effect.fail(notFound())
				}
				return {
					actorKey:
						user && !user.accountSuspended && !user.accountDeleting
							? user.mcpUser.userId
							: null,
				}
			}),
		),
	)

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
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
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
					{ getRequestContext },
					{ pushServerTiming },
					{ loadBlackFridayBanner },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/session-info.ts',
							() => import('../../src/app/session-info.ts'),
						),
						loadServerModule(
							'../../src/app/request-auth-cache.ts',
							() => import('../../src/app/request-auth-cache.ts'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'../../src/app-base-url.ts',
							() => import('../../src/app-base-url.ts'),
						),
						loadServerModule(
							'../../src/app/youtube-watch-ssr.ts',
							() => import('../../src/app/youtube-watch-ssr.ts'),
						),
						loadServerModule(
							'../../universal/youtube-watch.ts',
							() => import('../../universal/youtube-watch.ts'),
						),
						loadServerModule(
							'../../src/request-context.ts',
							() => import('../../src/request-context.ts'),
						),
						loadServerModule(
							'../../src/server-timing.ts',
							() => import('../../src/server-timing.ts'),
						),
						loadServerModule(
							'../campaigns/black-friday-2026/server.ts',
							() => import('../campaigns/black-friday-2026/server.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const appEnv = getEnv(env)
				setAuthSessionSecret(appEnv.COOKIE_SECRET)
				const request = getRequest()
				const [{ session, setCookie }, resolvedAuth] = yield* Effect.all(
					[
						pushServerTiming(
							getRequestContext(request)?.serverTiming,
							'session',
							() => loadSessionInfo(request, env, data.pathname),
						),
						loadResolvedRequestAuth(request, env),
					],
					{ concurrency: 'unbounded' },
				)
				if (setCookie) setResponseHeader('Set-Cookie', setCookie)
				const youtubeWatch = yield* loadYoutubeWatchLoaderData({
					env,
					loadPlaylists: parseYoutubeWatchSearch(data.search) !== null,
				})
				return {
					actorKey:
						session && resolvedAuth.user
							? resolvedAuth.user.mcpUser.userId
							: null,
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
					blackFridayBanner: yield* Effect.gen(function* () {
						const effectValue1 = yield* Clock.currentTimeMillis
						// effect-check: allow lazily loaded server banner loader exposes a Promise API.
						return yield* Effect.tryPromise({
							try: () =>
								loadBlackFridayBanner({
									env,
									user: session ? resolvedAuth.user : null,
									organizations: session?.organizations ?? null,
									now: new Date(effectValue1),
								}),
							catch: toEffectError,
						})
					}),
					canonicalOrigin: getCanonicalAppBaseUrl({
						env: appEnv,
						requestUrl: request.url,
					}),
				}
			}),
		),
	)
