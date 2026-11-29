// effect-edge: Promise callback for deferred Worker work
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { hasProfilePackageApp } from '#worker/package-app-profile-host.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { isSecureRequest } from '#app/auth-session.ts'
import {
	getAppBaseUrl,
	getPackageAppBaseUrl,
	parsePackageAppRequestHost,
} from '#worker/app-base-url.ts'
import { consumePackageAppOauthCode } from '#app/package-app-oauth-codes.ts'
import { needsPackageAppRunConsentForPerson } from '#app/package-app-run-consent.ts'
import { formatPackageAppOauthClientId } from '#app/package-app-oauth-client-id.ts'
import { resolvePackageAppOauthClient } from '#app/package-app-oauth-client-resolve.ts'
import {
	findLivePackageAppOauthGrant,
	notePackageAppOauthGrantUse,
} from '#app/package-app-oauth-grants.ts'
import {
	createPackageAppOauthCodeVerifier,
	createPackageAppOauthPkceCookie,
	createPackageAppOauthState,
	createS256CodeChallenge,
	destroyPackageAppOauthPkceCookie,
	readPackageAppOauthPkceState,
} from '#app/package-app-oauth-pkce-cookie.ts'
import {
	parsePackageAppOauthScopes,
	scopesIncludeEmail,
} from '#app/package-app-oauth-scopes.ts'
import {
	createPackageAppSessionCookie,
	destroyPackageAppSessionCookie,
	readPackageAppSession,
	type ParsedPackageAppSession,
} from '#app/package-app-session.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { endPackageRealtimeVisitSession } from '#worker/package-runtime/realtime-session.ts'
import {
	destroyPackageAppTicketCookie,
	readPackageAppTicket,
} from '#app/package-app-ticket.ts'
import {
	resolvePackageAppOrgOwnerByHandle,
	resolvePackageAppOwnerByStableUserId,
} from '#app/package-app-owner.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	packageAppSessionCredentialIsLive,
	viewerCanExecutePackageApp,
} from '#app/package-viewer-access.ts'
import { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import {
	isPackageAppOauthHostAuthPathname,
	normalizePackageAppOauthHostAuthPathname,
	packageAppOauthPaths,
} from '#universal/package-app-oauth-paths.ts'
import {
	isVerifiedAppCustomHostname,
	isVerifiedOrgCustomHostname,
	normalizeCustomHostname,
} from '#worker/package-app-custom-hostnames/lookup.ts'
import { lookupCachedPackageAppCustomHostname } from '#worker/package-app-custom-hostnames/lookup-cache.ts'
import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import { resolveDisplayName } from '#worker/identity/username.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { parsePackageAppSubdomainPath } from '#worker/package-runtime/package-app-serve.ts'
import { resolvePackageAppOauthInlineIdentity } from '#app/package-app-oauth-inline-identity.ts'

/**
 * Host-root `/-/auth/*` routes (and legacy `/_kody/auth/*`) on package-app origins and verified custom
 * domains (and on the app origin when `PACKAGE_APP_BASE_URL` is unset for
 * preview / path-based inline serving). Starts PKCE, exchanges the
 * authorization code for a per-app host-only package-app session cookie, clears
 * only that app's session on logout (shared hosts keep sibling app sessions),
 * and exposes `/me`.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */

function redirectResponse(location: string, setCookies: Array<string> = []) {
	const headers = new Headers({
		Location: location,
		'Cache-Control': 'no-store',
	})
	for (const cookie of setCookies) headers.append('Set-Cookie', cookie)
	return new Response(null, { status: 302, headers })
}

function badRequest(message: string, status = 400) {
	return new Response(message, {
		status,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

function normalizeReturnTo(raw: string | null, origin: string): string {
	if (!raw) return '/'
	return Result.match(
		Result.try(() => {
			if (raw.includes('\\')) return '/'
			// Resolve the way a browser would, then keep only a same-origin path.
			const url = new URL(raw, origin)
			if (url.origin !== origin || url.pathname.startsWith('//')) return '/'
			return `${url.pathname}${url.search}${url.hash}`
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return '/'
			},
		},
	)
}

function readAppSlugParam(url: URL) {
	const raw = (
		url.searchParams.get('app') ??
		url.searchParams.get('package') ??
		url.searchParams.get('kody_id')
	)?.trim()
	return raw ? raw.toLowerCase() : undefined
}

/** Best-effort leaf from a host-root `return_to` like `/packages/{leaf}/…`. */
function readAppSlugFromReturnTo(returnTo: string) {
	const match = /^\/packages\/([^/?#]+)/i.exec(returnTo)
	const raw = match?.[1]?.trim()
	return raw ? raw.toLowerCase() : undefined
}

const resolveVerifiedHostApp = Effect.fn(
	'package-app-oauth-host-auth.resolveVerifiedHostApp',
)(function* (input: {
	env: Env
	orgUsername: string
	kodyId: string
}): Effect.fn.Return<{ orgUsername: string; kodyId: string } | null, unknown> {
	// Never trust a raw subdomain label or query param as the OAuth owner —
	// the package must exist and be served under that handle.
	const resolved = yield* resolvePackageAppOauthClient({
		env: input.env,
		username: input.orgUsername,
		kodyId: input.kodyId,
	})
	if (!resolved) return null
	return {
		orgUsername: resolved.client.username,
		kodyId: resolved.client.kodyId,
	}
})

/**
 * Leaf from a same-origin `Referer` path `/{leaf}/…` or the legacy
 * `/packages/{leaf}/…`. Used on shared hosts so logout binds to the app that
 * initiated the navigation, not an attacker-chosen `?app=` on a sibling
 * package. Only package-app hosts mount packages at `/{leaf}`; on the app
 * origin (inline serving) only the legacy form is a package path.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */
function readAppSlugFromSameOriginReferer(
	request: Request,
	requestUrl: URL,
	input: { packageAppHost: boolean },
) {
	const referer = request.headers.get('Referer')
	if (!referer) return undefined
	return Result.match(
		Result.try(() => {
			const refererUrl = new URL(referer)
			if (refererUrl.origin !== requestUrl.origin) return undefined
			if (!input.packageAppHost) {
				return readAppSlugFromReturnTo(refererUrl.pathname)
			}
			return parsePackageAppSubdomainPath({
				pathname: refererUrl.pathname,
				username: '',
			})?.kodyId.toLowerCase()
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return undefined
			},
		},
	)
}

/**
 * Which package leaf logout should clear on this host.
 *
 * On shared multi-app hosts (`{user}.kody.run` and org custom hostnames), only
 * a same-origin Referer `/{leaf}` (or legacy `/packages/{leaf}`) may select a per-app cookie —
 * `?app=` / `return_to` are attacker-chosen on a top-level GET. Verified
 * single-app custom hostnames trust the hostname mapping. Shared-host logout
 * never waits on `APP_DB` (custom-domain lookup) so a D1 outage cannot block
 * cookie clearing. When nothing trusted resolves, callers skip session
 * cookie clearing: per-app names cannot be guessed.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */
const resolveLogoutAppSlug = Effect.fn(
	'package-app-oauth-host-auth.resolveLogoutAppSlug',
)(function* (input: {
	request: Request
	env: Env
	url: URL
	returnTo: string
}): Effect.fn.Return<string | null, unknown> {
	const requestHost = parsePackageAppRequestHost({
		env: input.env,
		url: input.url,
	})
	const inlineServing = !getPackageAppBaseUrl({ env: input.env })
	const fromReferer = readAppSlugFromSameOriginReferer(
		input.request,
		input.url,
		{ packageAppHost: !inlineServing },
	)
	if (requestHost?.kind === 'app-subdomain') return requestHost.kodyId
	if (requestHost?.kind === 'user-subdomain') {
		if (
			yield* legacy('package-app-profile-host.hasProfilePackageApp', () =>
				hasProfilePackageApp({
					env: input.env,
					username: requestHost.username,
				}),
			)
		) {
			return requestHost.username
		}
		return fromReferer ?? null
	}

	// Preview / path-based inline serving: no separate package-app zone, so
	// query / return_to remain useful when Referer is absent.
	if (inlineServing) {
		return (
			fromReferer ??
			readAppSlugParam(input.url) ??
			readAppSlugFromReturnTo(input.returnTo) ??
			null
		)
	}

	const hostname = normalizeCustomHostname(input.url.hostname)
	if (hostname) {
		const mapping = yield* legacy(
			'lookup-cache.lookupCachedPackageAppCustomHostname',
			() =>
				lookupCachedPackageAppCustomHostname({
					db: input.env.APP_DB,
					hostname,
				}),
		)
		if (mapping && isVerifiedAppCustomHostname(mapping)) {
			return mapping.kodyId.toLowerCase()
		}
		if (mapping && isVerifiedOrgCustomHostname(mapping)) {
			// Multi-app org custom host: same sibling rule as user subdomains.
			return fromReferer ?? null
		}
	}

	return fromReferer ?? null
})

const resolveHostApp = Effect.fn('package-app-oauth-host-auth.resolveHostApp')(
	function* (input: { request: Request; env: Env; url: URL }): Effect.fn.Return<
		{
			orgUsername: string
			kodyId: string
			useConfiguredAppOrigin: boolean
		} | null,
		unknown
	> {
		const requestHost = parsePackageAppRequestHost({
			env: input.env,
			url: input.url,
		})
		if (requestHost?.kind === 'app-subdomain') {
			const resolved = yield* resolveVerifiedHostApp({
				env: input.env,
				orgUsername: requestHost.username,
				kodyId: requestHost.kodyId,
			})
			return resolved ? { ...resolved, useConfiguredAppOrigin: false } : null
		}
		if (requestHost?.kind === 'user-subdomain') {
			// A profile package owns the whole host, so `?app=` cannot pick a sibling.
			const app = (yield* legacy(
				'package-app-profile-host.hasProfilePackageApp',
				() =>
					hasProfilePackageApp({
						env: input.env,
						username: requestHost.username,
					}),
			))
				? requestHost.username
				: readAppSlugParam(input.url)
			if (!app) return null
			const resolved = yield* resolveVerifiedHostApp({
				env: input.env,
				orgUsername: requestHost.username,
				kodyId: app,
			})
			return resolved ? { ...resolved, useConfiguredAppOrigin: false } : null
		}

		const hostname = normalizeCustomHostname(input.url.hostname)
		if (hostname) {
			const mapping = yield* legacy(
				'lookup-cache.lookupCachedPackageAppCustomHostname',
				() =>
					lookupCachedPackageAppCustomHostname({
						db: input.env.APP_DB,
						hostname,
					}),
			)
			if (mapping) {
				if (isVerifiedAppCustomHostname(mapping)) {
					const resolved = yield* resolveVerifiedHostApp({
						env: input.env,
						orgUsername: mapping.username,
						kodyId: mapping.kodyId.toLowerCase(),
					})
					return resolved ? { ...resolved, useConfiguredAppOrigin: true } : null
				}
				if (isVerifiedOrgCustomHostname(mapping)) {
					const app = readAppSlugParam(input.url)
					if (!app) return null
					const resolved = yield* resolveVerifiedHostApp({
						env: input.env,
						orgUsername: mapping.username,
						kodyId: app,
					})
					return resolved ? { ...resolved, useConfiguredAppOrigin: true } : null
				}
			}
		}

		// Preview / path-based inline serving: no package-app origin, so resolve
		// from query params or return_to on the app origin itself.
		if (!getPackageAppBaseUrl({ env: input.env })) {
			const inline = resolvePackageAppOauthInlineIdentity(input.url)
			if (!inline) return null
			const resolved = yield* resolveVerifiedHostApp({
				env: input.env,
				orgUsername: inline.orgUsername,
				kodyId: inline.kodyId,
			})
			return resolved ? { ...resolved, useConfiguredAppOrigin: false } : null
		}
		return null
	},
)

const handleLogin = Effect.fn('package-app-oauth-host-auth.handleLogin')(
	function* (input: { request: Request; env: Env; url: URL }) {
		const app = yield* resolveHostApp(input)
		if (!app) {
			return badRequest(
				'Unknown or unpublished package app for this host. On *.kody.run pass ?app={leaf} for a published package under this owner.',
			)
		}
		const { scopes, error: scopeError } = parsePackageAppOauthScopes(
			input.url.searchParams.get('scope'),
		)
		if (scopeError) return badRequest(scopeError)

		const secure = isSecureRequest(input.request)
		const verifier = createPackageAppOauthCodeVerifier()
		const state = createPackageAppOauthState()
		const returnTo = normalizeReturnTo(
			input.url.searchParams.get('return_to'),
			input.url.origin,
		)
		const clientId = formatPackageAppOauthClientId({
			username: app.orgUsername,
			kodyId: app.kodyId,
		})
		const redirectUri = `${input.url.origin}${packageAppOauthPaths.callback}`
		const challenge = yield* createS256CodeChallenge(verifier)
		const authorize = new URL(
			packageAppOauthPaths.authorize,
			getAppBaseUrl({
				env: input.env,
				requestUrl: app.useConfiguredAppOrigin ? undefined : input.request.url,
			}),
		)
		authorize.searchParams.set('response_type', 'code')
		authorize.searchParams.set('client_id', clientId)
		authorize.searchParams.set('redirect_uri', redirectUri)
		authorize.searchParams.set('state', state)
		authorize.searchParams.set('code_challenge', challenge)
		authorize.searchParams.set('code_challenge_method', 'S256')
		authorize.searchParams.set('scope', scopes.join(' '))
		if (input.url.searchParams.get('prompt') === 'consent') {
			authorize.searchParams.set('prompt', 'consent')
		}

		const pkceCookie = yield* createPackageAppOauthPkceCookie({
			env: input.env,
			secure,
			state: {
				v: 1,
				verifier,
				state,
				returnTo,
				orgUsername: app.orgUsername,
				kodyId: app.kodyId,
				scopes,
				clientId,
			},
		})
		return redirectResponse(authorize.toString(), [pkceCookie])
	},
)

const handleCallback = Effect.fn('package-app-oauth-host-auth.handleCallback')(
	function* (input: { request: Request; env: Env; url: URL }) {
		const code = input.url.searchParams.get('code')
		const state = input.url.searchParams.get('state')
		const oauthError = input.url.searchParams.get('error')
		const secure = isSecureRequest(input.request)
		const pkce = yield* readPackageAppOauthPkceState({
			request: input.request,
			env: input.env,
		})
		if (!pkce) {
			return badRequest('Missing sign-in state. Start again from the app.')
		}
		// Only clear the PKCE cookie when `state` matches — an unauthenticated
		// `?error=` navigation must not cancel a different pending sign-in.
		if (
			!state ||
			!(yield* legacy('timing-safe.timingSafeEqualString', () =>
				timingSafeEqualString(state, pkce.state),
			))
		) {
			return badRequest('Sign-in state mismatch. Start again from the app.')
		}
		const clearPkce = yield* destroyPackageAppOauthPkceCookie({
			env: input.env,
			secure,
		})

		if (oauthError) {
			return redirectResponse(
				normalizeReturnTo(pkce.returnTo, input.url.origin),
				[clearPkce],
			)
		}
		if (!code) {
			return badRequest('Missing authorization code.', 400)
		}

		// Echo the callback path the browser used so codes issued for a legacy
		// `/_kody/auth/callback` redirect URI still exchange.
		// Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
		const redirectUri = `${input.url.origin}${input.url.pathname}`
		const record = yield* consumePackageAppOauthCode({
			env: input.env,
			code,
			redirectUri,
			codeVerifier: pkce.verifier,
		})
		if (!record) {
			return badRequest('Authorization code was invalid or already used.', 403)
		}
		if (
			record.orgUsername !== pkce.orgUsername ||
			record.kodyId !== pkce.kodyId
		) {
			return badRequest(
				'Authorization code was issued for a different app.',
				403,
			)
		}

		const app = yield* resolvePackageAppOauthClient({
			env: input.env,
			username: record.orgUsername,
			kodyId: record.kodyId,
		})
		if (!app) return badRequest('This app is no longer available.', 403)
		const personId = personIdFromStored(record.personId)
		if (
			(yield* needsPackageAppRunConsentForPerson({
				db: input.env.APP_DB,
				ownerId: app.org.userId,
				packageId: app.savedPackage.id,
				personId,
			})) &&
			(yield* viewerCanExecutePackageApp({
				env: input.env,
				viewer: { userId: personId, username: record.username },
				ownerId: app.org.userId,
				appId: app.savedPackage.id,
			}))
		) {
			// Approval can be removed between code issuance and exchange. Start a
			// fresh authorization for the same app without creating a session.
			const login = new URL(packageAppOauthPaths.login, input.url)
			login.searchParams.set('app', pkce.kodyId)
			login.searchParams.set('return_to', pkce.returnTo)
			login.searchParams.set('scope', pkce.scopes.join(' '))
			return redirectResponse(login.toString(), [clearPkce])
		}

		const sessionCookies = yield* createPackageAppSessionCookie({
			env: input.env,
			session: {
				stableUserId: record.personId,
				username: record.orgUsername,
			},
			slug: record.kodyId,
			secure,
			expiresAt: record.sessionExpiresAt,
		})
		return redirectResponse(
			normalizeReturnTo(pkce.returnTo, input.url.origin),
			[clearPkce, ...sessionCookies],
		)
	},
)

/** Signing out of an app also closes the realtime sockets the session opened. */
const endPackageAppRealtimeVisit = Effect.fn(
	'package-app-oauth-host-auth.endPackageAppRealtimeVisit',
)(function* (input: {
	env: Env
	kodyId: string
	ended: ParsedPackageAppSession
}) {
	const org = yield* resolvePackageAppOrgOwnerByHandle({
		env: input.env,
		handle: input.ended.session.username,
	})
	if (!org) return
	const lookup = yield* legacy(
		'module-artifacts.resolveSavedPackageForPackageAppSlug',
		() =>
			resolveSavedPackageForPackageAppSlug({
				db: input.env.APP_DB,
				userId: org.userId,
				slug: input.kodyId,
			}),
	)
	if (!lookup?.savedPackage.hasApp) return
	yield* legacy('realtime-session.endPackageRealtimeVisitSession', () =>
		endPackageRealtimeVisitSession({
			env: input.env,
			userId: org.userId,
			packageId: lookup.savedPackage.id,
			session: {
				stableUserId: input.ended.session.stableUserId,
				issuedAt: input.ended.issuedAt,
				expiresAt: input.ended.expiresAt,
			},
		}),
	)
})

const handleLogout = Effect.fn('package-app-oauth-host-auth.handleLogout')(
	function* (input: { request: Request; env: Env; url: URL }) {
		const secure = isSecureRequest(input.request)
		const returnTo = normalizeReturnTo(
			input.url.searchParams.get('return_to'),
			input.url.origin,
		)
		// Shared hosts clear only the requesting leaf. Prefer same-origin Referer
		// `/{leaf}` (or legacy `/packages/{leaf}`) over `?app=` so a sibling
		// package cannot navigate the browser into clearing another app. Verified
		// app custom domains resolve from the hostname mapping. When no leaf is
		// known (older kit clients with `return_to=/` and no Referer), skip
		// session cookies: per-app names cannot be guessed.
		// Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
		const kodyId = yield* resolveLogoutAppSlug({ ...input, returnTo })
		const endedSession = kodyId
			? yield* readPackageAppSession({
					request: input.request,
					env: input.env,
					slug: kodyId,
				})
			: null
		// Best effort: logout never waits on D1. If closing fails (logged), the
		// session's sockets stay open until the access alarm finds the cookie
		// expired; the cookie itself is still cleared.
		if (kodyId && endedSession) {
			void deferWork('package-app-logout-realtime-end-failed', () =>
				runEdge(
					endPackageAppRealtimeVisit({
						env: input.env,
						kodyId,
						ended: endedSession,
					}),
				),
			)
		}
		const cookies = [
			...(kodyId
				? yield* destroyPackageAppSessionCookie({
						env: input.env,
						slug: kodyId,
						secure,
					})
				: []),
			yield* destroyPackageAppOauthPkceCookie({ env: input.env, secure }),
		]
		if (kodyId) {
			cookies.push(
				yield* destroyPackageAppTicketCookie({
					env: input.env,
					slug: kodyId,
					secure,
				}),
			)
		}
		return redirectResponse(returnTo, cookies)
	},
)

const readAvatarKeyForPerson = Effect.fn(
	'package-app-oauth-host-auth.readAvatarKeyForPerson',
)(function* (input: { env: Env; stableUserId: string }) {
	const row = yield* d1(
		'package-app-oauth-host-auth.readAvatarKeyForPerson.first',
		() =>
			input.env.APP_DB.prepare(
				`SELECT avatar_key FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(input.stableUserId)
				.first<{ avatar_key: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.avatar_key ?? null
})

const handleMe = Effect.fn('package-app-oauth-host-auth.handleMe')(
	function* (input: { request: Request; env: Env; url: URL }) {
		const app = yield* resolveHostApp(input)
		const slug = app?.kodyId ?? readAppSlugParam(input.url)
		if (!slug) {
			return Response.json(
				{ error: 'missing_app', message: 'Pass ?app={leaf} on this host.' },
				{ status: 400, headers: { 'Cache-Control': 'no-store' } },
			)
		}

		const parsedSession = yield* readPackageAppSession({
			request: input.request,
			env: input.env,
			slug,
		})
		if (!parsedSession) {
			return Response.json(
				{ error: 'unauthorized' },
				{ status: 401, headers: { 'Cache-Control': 'no-store' } },
			)
		}

		const person = yield* resolvePackageAppOwnerByStableUserId({
			env: input.env,
			stableUserId: parsedSession.session.stableUserId,
			issuedAt: parsedSession.issuedAt,
		})
		if (!person) {
			return Response.json(
				{ error: 'unauthorized' },
				{ status: 401, headers: { 'Cache-Control': 'no-store' } },
			)
		}

		const handle = (
			app?.orgUsername ?? parsedSession.session.username
		).toLowerCase()

		// An agent's visit session answers only while its credential can run the
		// app: neither the person's sign-in grant nor a ticket stands in for that.
		const sessionCredential = parsedSession.session.credential ?? null
		if (
			sessionCredential &&
			!(yield* packageAppSessionCredentialIsLive({
				env: input.env,
				stableUserId: parsedSession.session.stableUserId,
				credential: sessionCredential,
			}))
		) {
			return Response.json(
				{ error: 'unauthorized' },
				{ status: 401, headers: { 'Cache-Control': 'no-store' } },
			)
		}
		const grant = sessionCredential
			? null
			: yield* findLivePackageAppOauthGrant({
					db: input.env.APP_DB,
					personId: parsedSession.session.stableUserId,
					orgUsername: handle,
					kodyId: slug,
				})
		if (grant) {
			yield* notePackageAppOauthGrantUse({ db: input.env.APP_DB, grant })
		}

		let role: string | null = null
		const ticket = sessionCredential
			? null
			: yield* readPackageAppTicket({
					request: input.request,
					env: input.env,
					host: input.url.host,
					slug,
					session: {
						stableUserId: parsedSession.session.stableUserId,
						issuedAt: parsedSession.issuedAt,
					},
					secure: isSecureRequest(input.request),
				})
		if (ticket) {
			role = ticket.visitor.role
		} else if (!grant) {
			// No ticket and no OAuth grant: only package executors (owners /
			// collaborators with app:execute) may read /me.
			const org = yield* resolvePackageAppOrgOwnerByHandle({
				env: input.env,
				handle,
			})
			if (!org) {
				return Response.json(
					{ error: 'forbidden' },
					{ status: 403, headers: { 'Cache-Control': 'no-store' } },
				)
			}
			const lookup = yield* legacy(
				'module-artifacts.resolveSavedPackageForPackageAppSlug',
				() =>
					resolveSavedPackageForPackageAppSlug({
						db: input.env.APP_DB,
						userId: org.userId,
						slug,
					}),
			)
			const canExecute = yield* viewerCanExecutePackageApp({
				env: input.env,
				viewer: {
					userId: personIdFromStored(parsedSession.session.stableUserId),
					username: person.username,
				},
				ownerId: org.userId,
				appId: lookup?.savedPackage.id ?? null,
				credential: sessionCredential,
			})
			if (!canExecute) {
				return Response.json(
					{ error: 'forbidden' },
					{ status: 403, headers: { 'Cache-Control': 'no-store' } },
				)
			}
		}

		const avatarKey = yield* readAvatarKeyForPerson({
			env: input.env,
			stableUserId: parsedSession.session.stableUserId,
		})
		const relativeAvatar = buildUserAvatarUrl({
			username: person.username,
			avatarKey,
		})
		const avatarUrl = relativeAvatar
			? new URL(
					relativeAvatar,
					getAppBaseUrl({
						env: input.env,
						requestUrl: app?.useConfiguredAppOrigin
							? undefined
							: input.request.url,
					}),
				).toString()
			: undefined

		let emailClaim: string | undefined
		if (grant && scopesIncludeEmail(grant.scopes)) {
			emailClaim = person.email
		}

		return Response.json(
			{
				userId: parsedSession.session.stableUserId,
				username: person.username,
				displayName: resolveDisplayName({
					email: person.email,
					username: person.username,
				}),
				...(avatarUrl ? { avatarUrl } : {}),
				...(emailClaim ? { email: emailClaim } : {}),
				role,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		)
	},
)

/**
 * Dispatch `/-/auth/*` and legacy `/_kody/auth/*` on a package-app host with
 * no redirect between them. Returns null when the path is not an auth route so
 * the caller can continue serving the package.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */
export const handlePackageAppOauthHostAuth = Effect.fn(
	'package-app-oauth-host-auth.handlePackageAppOauthHostAuth',
)(function* (input: {
	request: Request
	env: Env
	url: URL
}): Effect.fn.Return<Response | null, unknown> {
	if (!isPackageAppOauthHostAuthPathname(input.url.pathname)) return null
	const pathname = normalizePackageAppOauthHostAuthPathname(input.url.pathname)

	if (pathname === packageAppOauthPaths.login) {
		if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
			return badRequest('Method not allowed.', 405)
		}
		return yield* handleLogin(input)
	}
	if (pathname === packageAppOauthPaths.callback) {
		if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
			return badRequest('Method not allowed.', 405)
		}
		return yield* handleCallback(input)
	}
	if (pathname === packageAppOauthPaths.logout) {
		if (
			input.request.method !== 'GET' &&
			input.request.method !== 'HEAD' &&
			input.request.method !== 'POST'
		) {
			return badRequest('Method not allowed.', 405)
		}
		return yield* handleLogout(input)
	}
	if (pathname === packageAppOauthPaths.me) {
		if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
			return badRequest('Method not allowed.', 405)
		}
		return yield* handleMe(input)
	}
	return badRequest('Unknown auth path.', 404)
})

/** True when a package-app origin request targets `/-/auth/*` or `/_kody/auth/*`. */
export function isPackageAppOauthHostAuthPath(pathname: string) {
	return isPackageAppOauthHostAuthPathname(pathname)
}
