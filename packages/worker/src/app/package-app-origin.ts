import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { recordRecapEvent } from '#worker/usage/record-recap-event.ts'
import { hasProfilePackageApp } from '#worker/package-app-profile-host.ts'
import { isPackageAppAdmissionSnapshotFresh } from '#worker/package-runtime/package-app-admission-snapshot.ts'
import { buildPackageAppPathMountCutoverLocation } from '#worker/package-runtime/package-app-path-mount-cutover.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppIdentity } from '@kody-internal/shared/runtime-worker.ts'
import {
	isPackageAppFrameRequest,
	packageAppFrame,
} from '#app/package-app-frame.ts'
import { html } from 'remix/html-template'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'
import { renderKodyHostPage } from '#app/package-app-host-page.ts'
import {
	buildPackageAppCustomHostnameUrl,
	buildPackageAppRootOrigin,
	isProfilePackage,
	buildPackageAppOpenPath,
	buildPackageAppPath,
	buildPackageAppSubdomainPath,
	buildPackageAppAuthSlug,
	buildPackagePagePath,
	packageAppHostEntryQueryParam,
	resolveHostedPackageAppUrl,
} from '@kody-internal/shared/public-urls.ts'
import {
	isPackageAppHostProbePath,
	isPackageAppHostRobotsTxtPath,
	isPackageAppLegacySubdomainMountPath,
	packageAppHostDefaultRobotsTxt,
	packageAppHostDefaultRobotsTxtHeader,
	packageAppHostSystemPrefix,
} from '@kody-internal/shared/package-app-host-paths.ts'
import { parseLegacyHosts } from '#worker/app-legacy-redirect.ts'
import { lookupCachedPackageAppCustomHostname } from '#worker/package-app-custom-hostnames/lookup-cache.ts'
import {
	isVerifiedAppCustomHostname,
	isVerifiedOrgCustomHostname,
	lookupVerifiedAppCustomHostnameForPackage,
	lookupVerifiedOrgCustomHostnameForPackage,
	normalizeCustomHostname,
} from '#worker/package-app-custom-hostnames/lookup.ts'
import type {
	VerifiedAppCustomHostname,
	VerifiedOrgCustomHostname,
	VerifiedPackageAppCustomHostname,
} from '#worker/package-app-custom-hostnames/types.ts'
import {
	type PackageAppSlugLookup,
	cacheSourceRow,
	getCachedSourceRow,
	invokeContractFreshnessTtlMs,
	sourceRowCacheVersion,
} from '#worker/package-invocations/invoke-contract-cache.ts'
import { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import { getCommunityListingByOwnerAndPackage } from '#worker/community/repo.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import {
	getAppBaseUrl,
	getPackageAppBaseUrl,
	getPackageAppLegacySubdomainRedirect,
	getPackageAppOriginConfigurationError,
	isKodyReservedCustomHostname,
	joinAppUrl,
	listPackageAppOrigins,
	parsePackageAppRequestHost,
} from '#worker/app-base-url.ts'
import { logPackageAppSetCookieDomainStripped } from '#worker/package-runtime/package-app-set-cookie.ts'
import { redirectToLoginWhenUnauthenticated } from '#app/auth-redirect.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { handlePackagePreviewOrigin } from '#worker/package-previews/origin.ts'
import {
	getAuthSessionExpiresAtMs,
	isSecureRequest,
	readParsedAuthSession,
} from '#app/auth-session.ts'
import {
	consumePackageAppHandoffToken,
	createPackageAppHandoffToken,
	packageAppHandoffQueryParam,
} from '#app/package-app-handoff.ts'
import {
	consumePackageAppOpenLinkToken,
	packageAppOpenLinkQueryParam,
	packageAppOpenLinkSessionTtlMs,
} from '#worker/app-visit/open-link.ts'
import { createHealthHandler } from '#app/handlers/health.ts'
import {
	needsPackageAppRunConsentForPerson,
	packageAppRunConsentResponse,
} from '#app/package-app-run-consent.ts'
import { packageAppRunConsentRequiredHeader } from '#worker/app-visit/run-consent-url.ts'
import {
	findLivePackageAppOauthGrant,
	notePackageAppOauthGrantUse,
} from '#app/package-app-oauth-grants.ts'
import {
	handlePackageAppOauthHostAuth,
	isPackageAppOauthHostAuthPath,
} from '#app/package-app-oauth-host-auth.ts'
import {
	type PackageAppOrgOwner,
	resolveCurrentPackageAppOwner,
	resolvePackageAppOrgOwnerByHandle,
} from '#app/package-app-owner.ts'
import { readPackageAppAdmission } from '#app/package-app-admission.ts'
import { viewerCanExecutePackageApp } from '#worker/authorization/package-viewer-access.ts'
import {
	authorizePackageAppAssetVisitorForOrg,
	authorizePackageAppVisitorForOrg,
	packageAppVisitSessionFor,
	type AuthorizedPackageAppServe,
} from '#app/package-app-visit-authorization.ts'
import {
	createPackageAppSessionCookie,
	isFrameFromKody,
	isPackageAppFrameRevoked,
	readPackageAppSession,
} from '#app/package-app-session.ts'
import {
	type PackageAppPath,
	parsePackageAppCustomHostnamePath,
	parsePackageAppPath,
	parsePackageAppSubdomainPath,
	servePackageAppRequest,
} from '#app/handlers/package-app.ts'
import { resolveInternetVisibleApprovedCommit } from '#app/package-app-internet-visible.ts'
import {
	approvedCommitCache,
	approvedCommitRevision,
} from '#worker/package-capabilities/approved-commit-cache.ts'
import {
	destroyPackageAppTicketCookie,
	mintPackageAppTicketCookie,
	readPackageAppTicket,
} from '#app/package-app-ticket.ts'
import {
	logPackageAppAccessEvent,
	logSampledPackageAppTicketAllow,
} from '#app/package-app-access-decision.ts'
import { parsePackageAppAssetRequestPath } from '#worker/package-runtime/package-app-assets.ts'
import {
	maybeHandleLegacyPackageAppSubdomainMount,
	recordPackageAppLegacyMountHit,
} from '#worker/package-runtime/package-app-legacy-mount.ts'
import { buildUnmatchedPackageAppOriginPathMessage } from '#worker/package-runtime/package-app-synthetic.ts'
import { isWebSocketUpgradeRequest } from '#worker/package-runtime/websocket-upgrade.ts'
import {
	pushServerTiming,
	recordServerTimingPhase,
	type ServerTimingEntry,
	unaccountedServerTimingMs,
} from '#worker/server-timing.ts'
import {
	getRequestContext,
	runWithRequestContext,
} from '#worker/request-context.ts'
import {
	deferPackageAppResponseRewrite,
	runWithPackageAppResponseRewrite,
} from '#worker/package-runtime/package-app-response-rewrite.ts'
import { deferWork, runWithDeferredWork } from '#worker/deferred-work.ts'
import { wantsJson } from '#worker/utils.ts'
import { resolvePublicPackageAppLocation } from '#worker/package-app-public-url.ts'

/**
 * Host-based isolation for hosted package apps.
 *
 * Package apps execute author-supplied HTML/JS. If they were served from the app
 * origin, that code would be same-site with `kody_session`: a package page could
 * call first-party endpoints with the owner's credentials, and the owner's
 * cookie was forwarded into the package worker. Serving them from a separate
 * registrable domain (`PACKAGE_APP_BASE_URL`) makes them cross-site, so the
 * `SameSite=Lax` session cookie never attaches.
 *
 * Within that domain, every user gets their own subdomain
 * (`{username}.<package-app host>`), so one user's package apps are a
 * different origin from every other user's: browser state (cookies, storage,
 * `document` access) never crosses accounts. The bare package-app origin (the
 * apex) serves no package code at all. It only redirects legacy path-based
 * URLs to the owning user's subdomain and sends the bare origin home.
 *
 * The app origin is the only host that can authenticate the owner, so a
 * signed-in person who may run the app still mints a short-lived single-use
 * handoff token and the user's package-app subdomain exchanges it for its own
 * host-scoped session cookie (named with the `__Host-` prefix on secure
 * requests so sibling subdomains cannot shadow it). The same host-only cookie
 * is set on a verified customer custom hostname. Anonymous visitors and
 * signed-in outsiders are not redirected there: `/@{username}/packages/…` on
 * the app origin stays on that origin and shows the saved-package page.
 *
 * A verified app-level
 * custom hostname serves that package at `/` (assets at `/_assets/...`).
 * A verified org-level hostname serves private apps at
 * `/{kodyId}` like `{slug}.kody.run` (legacy `/packages/{kodyId}` is still
 * served). Kody-owned routes on package-app hosts live under `/-/` (auth,
 * health). The app origin hands off to
 * the custom host when a binding exists (app-level first, then org-level).
 * Unverified hostnames stay refused.
 *
 * Internet-visible apps (`saved_packages.is_internet_visible`, ADR 0069) also
 * serve visitors without a usable session, anonymously: no handoff, no
 * visitor, and bridge calls that need an actor fail closed. Responses served
 * to a signed-in visitor are forced `private` so no shared cache can hand
 * them to someone else (`package-app-cache-headers.ts`).
 *
 * The origins never redirect to each other in a cycle: the app origin only
 * redirects people who may run the app *to* a package-app subdomain (or a
 * verified custom hostname), the apex only redirects to a subdomain or the
 * app origin, and a subdomain only ever redirects within itself (dropping a
 * consumed token from the URL). A request that arrives without a usable
 * session gets a terminal 403 with a link back to the app origin, so a
 * browser that refuses the cookie fails visibly instead of bouncing between
 * hosts. Everyone else who hits `/@{username}/packages/…` on the app origin
 * stays there.
 *
 * `/@{username}/webhooks/*` deliberately stays on the app origin: it is a
 * machine API authenticated by its own URL secret, it is never called by
 * package browser code, and moving it would widen the package-app domain's
 * surface for no benefit. It 404s here. Retired
 * `/@{username}/connectors/*` paths also 404 here.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */

/** Drops a handoff or open-link token, so neither is replayed or reaches app code. */
function withoutHandoffToken(url: URL) {
	const cleaned = new URL(url)
	cleaned.searchParams.delete(packageAppHandoffQueryParam)
	cleaned.searchParams.delete(packageAppOpenLinkQueryParam)
	return cleaned
}

function withoutAppHostEntryMarker(url: URL) {
	const cleaned = new URL(url)
	cleaned.searchParams.delete(packageAppHostEntryQueryParam)
	return cleaned
}

function redirectResponse(input: {
	location: string
	status: 302 | 303 | 307 | 308
	setCookie?: string | Array<string>
	cacheControl?: string
}) {
	const headers = new Headers({
		Location: input.location,
		'Cache-Control': input.cacheControl ?? 'no-store',
	})
	const cookies =
		input.setCookie == null
			? []
			: Array.isArray(input.setCookie)
				? input.setCookie
				: [input.setCookie]
	for (const cookie of cookies) headers.append('Set-Cookie', cookie)
	return new Response(null, { status: input.status, headers })
}

function createPackageAppOriginConfigurationErrorResponse(message: string) {
	return new Response(`Hosted package apps are unavailable. ${message}`, {
		status: 500,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

function createUnmatchedPackageAppPathResponse() {
	return new Response(buildUnmatchedPackageAppOriginPathMessage(), {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

/**
 * Hosted URL for a handoff redirect. Uses
 * {@link resolvePublicPackageAppLocation} (custom hostname or subdomain via
 * the shared public-urls helpers) so hosted path shape stays in one place.
 * Falls back to the subdomain builder when the public helper returns null.
 */
async function buildHandoffHostedTarget(input: {
	env: Env
	packageAppOrigin: string
	packagePath: PackageAppPath
	kodyId: string
	url: URL
}) {
	const restPath =
		input.packagePath.restPath === '/' ? null : input.packagePath.restPath
	const appHostOrigin = input.url.searchParams.has(
		packageAppHostEntryQueryParam,
	)
		? buildPackageAppRootOrigin({
				packageAppOrigin: input.packageAppOrigin,
				username: input.packagePath.username,
				kodyId: input.kodyId,
				appId: input.packagePath.appId,
			})
		: null
	if (appHostOrigin) {
		const target = new URL(
			buildPackageAppCustomHostnameUrl({ origin: appHostOrigin, restPath }),
		)
		target.search = withoutAppHostEntryMarker(
			withoutHandoffToken(input.url),
		).search
		return target
	}
	const publicLocation = await resolvePublicPackageAppLocation({
		env: input.env,
		username: input.packagePath.username,
		kodyId: input.kodyId,
		appId: input.packagePath.appId,
		restPath,
	})
	const target = new URL(
		publicLocation?.hostedUrl ??
			resolveHostedPackageAppUrl({
				packageAppBaseUrl: input.packageAppOrigin,
				appBaseUrl: input.packageAppOrigin,
				username: input.packagePath.username,
				kodyId: input.kodyId,
				appId: input.packagePath.appId,
				restPath,
			}),
	)
	target.search = withoutAppHostEntryMarker(
		withoutHandoffToken(input.url),
	).search
	return target
}

/**
 * Sync hosted URL for call sites that already know there is no custom
 * hostname. Prefer {@link buildHandoffHostedTarget} for handoff.
 */
function buildHostedTarget(input: {
	packageAppOrigin: string
	packagePath: PackageAppPath
	url: URL
}) {
	const target = new URL(
		resolveHostedPackageAppUrl({
			packageAppBaseUrl: input.packageAppOrigin,
			appBaseUrl: input.packageAppOrigin,
			username: input.packagePath.username,
			kodyId: input.packagePath.kodyId,
			appId: input.packagePath.appId,
			restPath:
				input.packagePath.restPath === '/' ? null : input.packagePath.restPath,
		}),
	)
	target.search = withoutHandoffToken(input.url).search
	return target
}

/**
 * The app-origin Open app URL: `/@{user}/packages/{name}/open`, which
 * authenticates and starts a fresh handoff.
 */
function buildAppOriginEntryUrl(input: {
	env: Env
	appBaseUrl: string
	packagePath: PackageAppPath
	url: URL
}) {
	const entry = new URL(
		`${input.appBaseUrl.replace(/\/+$/, '')}${buildPackageAppOpenPath({
			username: input.packagePath.username,
			kodyId: input.packagePath.kodyId,
			appId: input.packagePath.appId,
			restPath:
				input.packagePath.restPath === '/' ? null : input.packagePath.restPath,
		})}`,
	)
	entry.search = withoutHandoffToken(input.url).search
	// Root-mounted on a package-app host: the app's own host, or the owner's
	// bare host when this is their profile package.
	const hostKind = parsePackageAppRequestHost({
		env: input.env,
		url: input.url,
	})?.kind
	if (
		hostKind === 'app-subdomain' ||
		(hostKind === 'user-subdomain' &&
			input.packagePath.mount === 'custom-hostname')
	) {
		entry.searchParams.set(packageAppHostEntryQueryParam, '1')
	}
	return entry
}

/**
 * Terminal response for a package-app request with no usable package-app
 * session. Deliberately not a redirect back to the app origin: only the visitor
 * can decide to start a new handoff, so a broken cookie cannot loop.
 */
function createPackageAppSessionRequiredResponse(input: {
	env: Env
	request: Request
	appOriginUrl: URL
	handoffPresented: boolean
}) {
	const openUrl = input.appOriginUrl.toString()
	const headers = {
		'Cache-Control': 'no-store',
		'X-Kody-Handoff': input.handoffPresented ? 'rejected' : 'required',
	}
	const message = input.handoffPresented
		? 'Kody could not complete the session handoff. The link may have expired or already been used.'
		: 'Hosted package apps run on their own domain and need a Kody handoff before they can load.'
	if (input.request.headers.get('Sec-Fetch-Dest') === 'iframe') {
		// A blocked third-party cookie cannot be fixed with a link that tries
		// to navigate this sandbox back to Kody.
		return new Response(
			'This app couldn’t sign you in here. Use “Open in browser” above.',
			{
				status: 403,
				headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
			},
		)
	}
	if (wantsJson(input.request)) {
		return Response.json(
			{
				error: 'Package app session required',
				message,
				next_step: `Open the app from Kody at ${openUrl}.`,
			},
			{ status: 403, headers },
		)
	}
	const troubleshooting = input.handoffPresented
		? 'If Continue keeps bringing you back here with the handoff parameter still in the address bar, the package-app domain did not accept the token. That is not a cookie setting. Try once more, and if it still fails this is a server-side handoff problem.'
		: "If you keep landing here, your browser is refusing this site's cookie. Allow cookies for this domain and try again."
	return renderKodyHostPage({
		env: input.env,
		appBaseUrl: input.appOriginUrl.origin,
		title: 'Open this package app from Kody',
		testId: 'package-app-session-required',
		body: html`<p>
			Hosted package apps run on their own domain, so Kody has to hand off your
			signed-in session before this app can load.
		</p>`,
		actions: [
			{
				href: openUrl,
				label: 'Continue to this app',
				variant: 'primary',
				testId: 'package-app-continue',
			},
		],
		footnote: troubleshooting,
		status: 403,
		headers,
	})
}

/**
 * Terminal response for an open link that cannot start a visit: expired,
 * already used, minted for another app or host, or no longer authorized.
 */
function createOpenLinkRejectedResponse(input: { env: Env; request: Request }) {
	const headers = {
		'Cache-Control': 'no-store',
		'X-Kody-Open-Link': 'rejected',
	}
	const message =
		'This open link cannot be used. It may have expired, already been used, or been made for another app.'
	const nextStep =
		'Ask your agent to call appOpenLink (or run kody app open-link) again and open the new link.'
	if (wantsJson(input.request)) {
		return Response.json(
			{ error: 'app_open_link_rejected', message, next_step: nextStep },
			{ status: 403, headers },
		)
	}
	return renderKodyHostPage({
		env: input.env,
		appBaseUrl: getAppBaseUrl({ env: input.env }),
		title: 'This open link cannot be used',
		testId: 'package-app-open-link-rejected',
		body: html`<p>${message}</p>
			<p>${nextStep}</p>`,
		actions: [],
		status: 403,
		headers,
	})
}

function redirectToPackagePage(input: {
	env: Env
	request: Request
	packagePath: PackageAppPath
	status?: 302 | 303
}) {
	return redirectResponse({
		location: joinAppUrl({
			env: input.env,
			path: buildPackagePagePath({
				username: input.packagePath.username,
				kodyId: input.packagePath.kodyId,
			}),
			requestUrl: input.request.url,
		}),
		status: input.status ?? 302,
	})
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
	if (result.status === 'rejected') throw result.reason
	return result.value
}

/**
 * When a package-app URL still uses a retired slug, permanent-308 to the
 * current leaf so handoff tokens and the served app stay on one canonical path.
 * Returns null when the slug is live or unknown (caller continues as today).
 */
async function redirectRetiredPackageAppSlug(input: {
	env: Env
	url: URL
	packagePath: PackageAppPath
	admission?: PackageAppAdmissionRead
	/**
	 * Build the Location path for the current leaf. App-origin handoff uses the
	 * path mount; subdomain serve uses the subdomain mount.
	 */
	buildLocation: (currentSlug: string) => string
}): Promise<Response | null> {
	const org = await resolveHostAdmissionOrg(
		input.env,
		input.packagePath.username,
		input.admission,
	)
	if (!org) return null
	const lookup = await resolveHostAdmissionSlug(
		input.env,
		org.userId,
		input.packagePath.kodyId,
		input.admission,
	)
	if (!lookup?.retired) return null
	// Location must use the name leaf (Kent: slug = package name leaf), not
	// savedPackage.kodyId, which can diverge until Phase 2's single writer.
	const currentSlug = getPackageNameLeaf(lookup.savedPackage.name)
	const target = new URL(input.buildLocation(currentSlug), input.url)
	target.search = withoutHandoffToken(input.url).search
	return redirectResponse({
		location:
			target.origin === input.url.origin
				? `${target.pathname}${target.search}`
				: target.toString(),
		status: 308,
		// Source slug can be reclaimed by a later package; positive freshness
		// would keep sending browsers to the wrong app.
		cacheControl: 'no-store',
	})
}

type PackageAppAdmissionRead = ReturnType<typeof createPackageAppAdmissionRead>

const packageAppAdmissionAttempts = 2

function createPackageAppAdmissionRead(input: {
	env: Env
	packagePath: PackageAppPath
	boundPackageId?: string
	useEdgeAdmission?: boolean
}) {
	let pending:
		| {
				revision: number
				approvalVersion: number
				sourceVersion: number
				startedAt: number
				result: ReturnType<typeof readPackageAppAdmission>
		  }
		| undefined
	let attempts = 0
	let snapshotKv = input.useEdgeAdmission
		? input.env.BUNDLE_ARTIFACTS_KV
		: undefined
	return {
		boundPackageId: input.boundPackageId,
		current: () => pending,
		discard: () => {
			pending = undefined
		},
		read: async () => {
			for (;;) {
				const revision = approvedCommitRevision()
				if (pending?.revision !== revision) {
					if (attempts >= packageAppAdmissionAttempts) return null
					attempts++
					const edgeKv = snapshotKv
					snapshotKv = undefined
					// Attribute the shared D1 miss here; individual phase timings also include any wait on it.
					pending = {
						revision,
						approvalVersion: approvedCommitCache.snapshotVersion(),
						sourceVersion: sourceRowCacheVersion(),
						startedAt: Date.now(),
						result: pushServerTiming(
							packageAppServerTiming(),
							'admission',
							() =>
								readPackageAppAdmission({
									db: input.env.APP_DB,
									...(edgeKv &&
										(typeof __KODY_APP_FRONT__ !== 'undefined' &&
										__KODY_APP_FRONT__
											? { preferAdmissionRecord: true }
											: { snapshotKv: edgeKv })),
									handle: input.packagePath.username,
									slug: input.packagePath.kodyId,
									...(input.boundPackageId && {
										boundPackageId: input.boundPackageId,
									}),
								}),
						),
					}
				}
				const read = pending
				const result = await read.result
				if (
					result?.snapshotStartedAt !== undefined &&
					!isPackageAppAdmissionSnapshotFresh(result.snapshotStartedAt)
				) {
					if (pending === read) {
						pending = undefined
						attempts--
					}
					continue
				}
				if (revision === approvedCommitRevision()) return result
			}
		},
	}
}

function routingAdmission(input: {
	env: Env
	url: URL
	packagePath: PackageAppPath
	useEdgeAdmission?: boolean
}) {
	if (
		input.url.searchParams.has(packageAppHandoffQueryParam) ||
		input.url.searchParams.has(packageAppOpenLinkQueryParam)
	)
		return undefined
	return createPackageAppAdmissionRead(input)
}

function currentPackageAppOwner(
	env: Env,
	hostOrg: PackageAppOrgOwner,
	lookup: PackageAppSlugLookup | null,
) {
	return resolveCurrentPackageAppOwner({
		env,
		hostOrg,
		savedPackage: lookup?.savedPackage,
	})
}

/** The path a moved package serves under: its current owner's handle. */
function packagePathForOwner(
	packagePath: PackageAppPath,
	handle: string,
	owner: { username: string },
): PackageAppPath {
	return owner.username === handle
		? packagePath
		: { ...packagePath, username: owner.username }
}

function resolveHostAdmissionOrg(
	env: Env,
	handle: string,
	admission?: PackageAppAdmissionRead,
) {
	return resolvePackageAppOrgOwnerByHandle({
		env,
		handle,
		...(admission && {
			load: async () => {
				const result = await admission.read()
				return {
					org: result?.org ?? null,
					retain: result?.snapshotStartedAt === undefined,
				}
			},
		}),
	})
}

function resolveHostAdmissionSlug(
	env: Env,
	userId: string,
	slug: string,
	admission?: PackageAppAdmissionRead,
) {
	let retain = true
	return resolveSavedPackageForPackageAppSlug({
		db: env.APP_DB,
		userId,
		slug,
		...(admission?.boundPackageId && {
			boundPackageId: admission.boundPackageId,
		}),
		...(admission && {
			load: async () => {
				const result = await admission.read()
				retain = result?.snapshotStartedAt === undefined
				return result?.org.userId === userId ? result.lookup : null
			},
			retainLoaded: () => retain,
		}),
	})
}

function requestHostname(url: URL) {
	return url.hostname.toLowerCase().replace(/\.+$/, '')
}

function configuredAppHostnames(env: Env) {
	const hostnames: Array<string> = []
	const configured = env.APP_BASE_URL?.trim()
	if (configured) {
		try {
			hostnames.push(requestHostname(new URL(configured)))
		} catch {
			// Ignore an unparsable app origin; custom-host lookup stays closed.
		}
	}
	for (const hostname of parseLegacyHosts(env.APP_LEGACY_HOSTS)) {
		if (!hostnames.includes(hostname)) hostnames.push(hostname)
	}
	return hostnames
}

/**
 * Verified app-level custom hostname for this request, if any.
 * Returns null for the app origin, package-app hosts, `*.workers.dev`, and
 * any hostname that is not both active and serving an app binding. Callers
 * that already refused the host can then let the request through.
 */
export async function resolveVerifiedCustomHostnameIfEnabled(
	request: Request,
	env: Env,
): Promise<VerifiedPackageAppCustomHostname | null> {
	let url: URL
	try {
		url = new URL(request.url)
	} catch {
		return null
	}
	const hostname = normalizeCustomHostname(url.hostname)
	if (!hostname) return null
	const appHostnames = configuredAppHostnames(env)
	// Custom domains are a hosted-origin feature. With no canonical app host
	// configured, skip the lookup so ordinary test traffic stays off D1.
	if (appHostnames.length === 0) return null
	if (appHostnames.includes(hostname)) return null
	if (parsePackageAppRequestHost({ env, url })) return null
	// Author code on a customer host must stay cross-site from Kody cookies.
	// Registration refuses the same hosts (see addPackageAppCustomHostname).
	if (isKodyReservedCustomHostname({ env, hostname })) return null
	const mapping = await lookupCachedPackageAppCustomHostname({
		db: env.APP_DB,
		hostname,
	})
	if (!mapping) return null
	if (isVerifiedAppCustomHostname(mapping)) return mapping
	if (isVerifiedOrgCustomHostname(mapping)) return mapping
	return null
}

export type ResolveVerifiedCustomHostname =
	() => Promise<VerifiedPackageAppCustomHostname | null>

export function createVerifiedCustomHostnameResolver(
	request: Request,
	env: Env,
): ResolveVerifiedCustomHostname {
	let pending: ReturnType<ResolveVerifiedCustomHostname> | undefined
	return () =>
		(pending ??= resolveVerifiedCustomHostnameIfEnabled(request, env))
}

async function buildCustomHostnameHandoffTarget(input: {
	env: Env
	packagePath: PackageAppPath
	url: URL
}): Promise<{
	target: URL
	kodyId: string
	bindingKind: 'app' | 'org'
} | null> {
	const appMapping = await lookupVerifiedAppCustomHostnameForPackage({
		db: input.env.APP_DB,
		username: input.packagePath.username,
		kodyId: input.packagePath.kodyId,
		appId: input.packagePath.appId,
	})
	const mapping =
		appMapping ??
		(await lookupVerifiedOrgCustomHostnameForPackage({
			db: input.env.APP_DB,
			username: input.packagePath.username,
			kodyId: input.packagePath.kodyId,
		}))
	if (!mapping) return null
	const target =
		mapping.bindingKind === 'app'
			? new URL(
					buildPackageAppCustomHostnameUrl({
						origin: `https://${mapping.hostname}`,
						restPath:
							input.packagePath.restPath === '/'
								? null
								: input.packagePath.restPath,
					}),
				)
			: new URL(
					buildPackageAppSubdomainPath({
						kodyId: input.packagePath.kodyId,
						appId: input.packagePath.appId,
						restPath:
							input.packagePath.restPath === '/'
								? null
								: input.packagePath.restPath,
					}),
					`https://${mapping.hostname}`,
				)
	target.search = withoutHandoffToken(input.url).search
	const handoffKodyId =
		mapping.bindingKind === 'app' ? mapping.kodyId : input.packagePath.kodyId
	return { target, kodyId: handoffKodyId, bindingKind: mapping.bindingKind }
}

/**
 * The app's own sign-in start (`/-/auth/login` on its hosted origin) for a
 * Kody package path such as `/@{user}/packages/{name}/open`. "Sign in on
 * another device" (ADR 0094) goes through it so the limited browser holds the
 * app host's PKCE cookie, exactly like the app's normal Sign in link.
 */
export async function resolvePackageAppSignInStartUrl(input: {
	env: Env
	requestUrl: URL
	packagePath: PackageAppPath
}) {
	const { env, packagePath } = input
	const entry = new URL(input.requestUrl)
	const packageAppOrigin = getPackageAppBaseUrl({ env })
	let target = entry
	let kodyId = packagePath.kodyId
	if (packageAppOrigin) {
		const custom = await buildCustomHostnameHandoffTarget({
			env,
			packagePath,
			url: entry,
		})
		kodyId = custom?.kodyId ?? packagePath.kodyId
		target =
			custom?.target ??
			(await buildHandoffHostedTarget({
				env,
				packageAppOrigin,
				packagePath,
				kodyId,
				url: entry,
			}))
	}
	// Inline serving (no package-app origin) runs the app on this origin under
	// `/@{user}/packages/{name}`, so the return path drops the `/open` hop.
	const returnTo = packageAppOrigin
		? withoutHandoffToken(target)
		: new URL(
				buildPackageAppPath({
					username: packagePath.username,
					kodyId: packagePath.kodyId,
					restPath: packagePath.restPath === '/' ? null : packagePath.restPath,
				}),
				entry.origin,
			)
	if (!packageAppOrigin) returnTo.search = withoutHandoffToken(entry).search
	const login = new URL(packageAppOauthPaths.login, target.origin)
	login.searchParams.set('org', packagePath.username)
	login.searchParams.set('app', kodyId)
	login.searchParams.set('return_to', `${returnTo.pathname}${returnTo.search}`)
	return login
}

/**
 * App-origin `/@{username}/packages/…` when a separate package-app origin is
 * configured. The app origin never executes package code.
 *
 * People who may run the app still hand off (302 + token on GET/HEAD, 307
 * without a token on other methods) because `*.kody.run` and custom domains
 * authenticate only with the host-scoped cookie that token mints. Everyone
 * else stays on the app origin: the saved-package page, or a same-origin
 * landing that links to the real origin when the package page itself would
 * hide a private internet-visible app. Nothing here redirects anonymous
 * visitors or signed-in outsiders off the app origin.
 */
async function handleAppOriginPackageAppPath(input: {
	request: Request
	env: Env
	url: URL
	packagePath: PackageAppPath
	packageAppOrigin: string
	embedded: boolean
}) {
	const { request, env, url, packagePath, packageAppOrigin, embedded } = input

	// Resolve retired slugs before minting a handoff bound to the URL slug.
	// The 308 stays on the app origin.
	const serverTiming = packageAppServerTiming()
	const retiredRedirect = await pushServerTiming(
		serverTiming,
		'retiredSlug',
		() =>
			redirectRetiredPackageAppSlug({
				env,
				url,
				packagePath,
				buildLocation: (currentSlug) =>
					buildPackageAppOpenPath({
						username: packagePath.username,
						kodyId: currentSlug,
						appId: packagePath.appId,
						restPath:
							packagePath.restPath === '/' ? null : packagePath.restPath,
					}),
			}),
	)
	if (retiredRedirect)
		return embedded ? packageAppFrame(url, 'unavailable') : retiredRedirect

	const hostOrg = await pushServerTiming(serverTiming, 'org', () =>
		resolvePackageAppOrgOwnerByHandle({
			env,
			handle: packagePath.username,
		}),
	)
	const slugLookup = hostOrg
		? await pushServerTiming(serverTiming, 'appSlug', () =>
				resolveSavedPackageForPackageAppSlug({
					db: env.APP_DB,
					userId: hostOrg.userId,
					slug: buildPackageAppAuthSlug(packagePath),
				}),
			)
		: null
	const org =
		hostOrg && (await currentPackageAppOwner(env, hostOrg, slugLookup))
	// The approved commit and the visitor's access are independent reads;
	// outcomes are taken in the original order.
	const [approvedCommitRead, userRead] = await Promise.allSettled([
		pushServerTiming(serverTiming, 'approvedCommit', () =>
			resolveInternetVisibleApprovedCommit({
				env,
				lookup: slugLookup,
			}),
		),
		pushServerTiming(serverTiming, 'appUser', () =>
			readAuthenticatedAppUser(request, env),
		),
	])
	const internetVisible = Boolean(settledValue(approvedCommitRead))
	const user = settledValue(userRead)
	const canExecute =
		user && org
			? await pushServerTiming(serverTiming, 'owner', () =>
					viewerCanExecutePackageApp({
						env,
						viewer: user.mcpUser,
						ownerId: org.userId,
						appId: slugLookup?.savedPackage.id ?? null,
					}),
				)
			: false

	if (!user || !org || !canExecute) {
		// Every frame starts with a fresh handoff for the active Kody account.
		// Even a public host may still have a previous account's frame cookie.
		if (embedded) return packageAppFrame(url, 'unavailable')
		// A session-gated app has no anonymous page. Login stays on the app
		// origin and returns the visitor to this path, so an expired owner
		// session can still hand off. It does not reveal whether the package
		// exists.
		if (
			!user &&
			!internetVisible &&
			(request.method === 'GET' || request.method === 'HEAD')
		) {
			return await redirectToLoginWhenUnauthenticated(request, env)
		}
		return await stayOnAppOriginPackagePage({
			request,
			env,
			url,
			packagePath,
			packageAppOrigin,
			internetVisible,
			savedPackage: slugLookup?.savedPackage ?? null,
			signedIn: Boolean(user),
		})
	}

	if (
		slugLookup?.savedPackage.hasApp &&
		(await needsPackageAppRunConsentForPerson({
			db: env.APP_DB,
			packageId: slugLookup.savedPackage.id,
			appId: packagePath.appId,
			ownerId: org.userId,
			personId: user.mcpUser.userId,
		}))
	) {
		if (embedded) return packageAppFrame(url, 'approval')
		return packageAppRunConsentResponse({
			request,
			baseUrl: url.origin,
			packagePath,
		})
	}

	// A visitor who started on the app's own host returns there, even when the
	// app also has a custom hostname: each host holds its own session.
	const fromAppHost = url.searchParams.has(packageAppHostEntryQueryParam)
	const customHandoff = fromAppHost
		? null
		: await buildCustomHostnameHandoffTarget({
				env,
				packagePath,
				url,
			})
	// Org-level custom hostnames serve only session-gated apps, so an
	// internet-visible app keeps its app-level hostname or the subdomain.
	const usableCustomHandoff =
		customHandoff && !(internetVisible && customHandoff.bindingKind === 'org')
			? customHandoff
			: null
	// Custom-host consume binds to the mapping leaf/slug (lowercased). Mint
	// with that id so a mixed-case app-origin URL cannot fail the path check.
	const handoffKodyId = usableCustomHandoff?.kodyId ?? packagePath.kodyId
	const target =
		usableCustomHandoff?.target ??
		(await buildHandoffHostedTarget({
			env,
			packageAppOrigin,
			packagePath,
			kodyId: handoffKodyId,
			url,
		}))

	// A non-safe method cannot carry a handoff token. Preserve the method and
	// let the package-app host authorize it with a cookie the visitor already
	// holds. This runs only after we know they may run the app.
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return redirectResponse({ location: target.toString(), status: 307 })
	}

	const parsedSession = await readParsedAuthSession(request)
	if (!parsedSession?.sessionId) {
		if (embedded) return packageAppFrame(url, 'unavailable')
		return await redirectToLoginWhenUnauthenticated(request, env)
	}

	target.searchParams.set(
		packageAppHandoffQueryParam,
		await createPackageAppHandoffToken({
			env,
			claims: {
				// Visitor person; the org handle lives in `username`.
				stableUserId: user.mcpUser.userId,
				username: packagePath.username,
				kodyId: buildPackageAppAuthSlug({
					kodyId: handoffKodyId,
					appId: packagePath.appId,
				}),
				...(embedded && {
					frame: {
						origin: target.origin,
						sessionId: parsedSession.sessionId,
						activationId: parsedSession.activationId ?? parsedSession.sessionId,
					},
				}),
			},
			sessionExpiresAt: getAuthSessionExpiresAtMs({
				rememberMe: parsedSession.session.rememberMe,
				issuedAt: parsedSession.issuedAt,
			}),
		}),
	)
	return embedded
		? packageAppFrame(url, target)
		: redirectResponse({ location: target.toString(), status: 302 })
}

/**
 * The saved-package page includes a hosted-app link for a signed-in viewer of
 * a private or hidden package (the no-access page) and for anyone when the
 * package is public and listed. An unlisted public package renders
 * unauthorized and has no link.
 */
async function packagePageShowsHostedAppLink(input: {
	env: Env
	savedPackage: {
		id: string
		userId: string
		isPrivate: boolean
		hidden: boolean
	} | null
	signedIn: boolean
}) {
	const saved = input.savedPackage
	if (!saved) return false
	if (saved.isPrivate || saved.hidden) return input.signedIn
	try {
		const listing = await getCommunityListingByOwnerAndPackage(
			input.env.APP_DB,
			{
				ownerUserId: saved.userId,
				packageId: saved.id,
			},
		)
		return listing?.status === 'active'
	} catch (error) {
		reportHandledError('package-page-shows-hosted-app-link-listing-read', error)
		return false
	}
}

/**
 * Anonymous visitors and signed-in outsiders never leave the app origin.
 * GET/HEAD of a package page that can show the app goes there. A page that
 * cannot (anonymous private or hidden, or a public package with no listing)
 * renders a same-origin landing that links to the real origin. Other methods
 * 303 to the package page so a body is not replayed onto an author-controlled
 * host.
 */
async function stayOnAppOriginPackagePage(input: {
	request: Request
	env: Env
	url: URL
	packagePath: PackageAppPath
	packageAppOrigin: string
	internetVisible: boolean
	savedPackage: {
		id: string
		userId: string
		isPrivate: boolean
		hidden: boolean
	} | null
	signedIn: boolean
}) {
	const packagePageRedirect = () =>
		redirectToPackagePage({
			env: input.env,
			request: input.request,
			packagePath: input.packagePath,
			status:
				input.request.method === 'GET' || input.request.method === 'HEAD'
					? 302
					: 303,
		})
	if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
		return packagePageRedirect()
	}
	if (input.internetVisible && !(await packagePageShowsHostedAppLink(input))) {
		const restPath =
			input.packagePath.restPath === '/' ? null : input.packagePath.restPath
		const location = await resolvePublicPackageAppLocation({
			env: input.env,
			username: input.packagePath.username,
			kodyId: input.packagePath.kodyId,
			restPath,
		})
		const target = location
			? new URL(location.hostedUrl)
			: buildHostedTarget({
					packageAppOrigin: input.packageAppOrigin,
					packagePath: input.packagePath,
					url: input.url,
				})
		target.search = withoutHandoffToken(input.url).search
		return createPackageAppOriginLinkResponse({
			env: input.env,
			request: input.request,
			appUrl: target.toString(),
			packagePagePath: buildPackagePagePath({
				username: input.packagePath.username,
				kodyId: input.packagePath.kodyId,
			}),
			packageName: `@${input.packagePath.username}/${input.packagePath.kodyId}`,
		})
	}
	return packagePageRedirect()
}

/**
 * Same-origin page for an old `/@{username}/packages/…` link whose package
 * page would not show the app. The visitor chooses the real origin; nothing
 * redirects them there.
 */
function createPackageAppOriginLinkResponse(input: {
	env: Env
	request: Request
	appUrl: string
	packagePagePath: string
	packageName: string
}) {
	const headers = {
		'Cache-Control': 'no-store',
		'X-Robots-Tag': 'noindex',
	}
	if (input.request.method === 'HEAD') {
		return new Response(null, { status: 200, headers })
	}
	return renderKodyHostPage({
		env: input.env,
		appBaseUrl: getAppBaseUrl({ env: input.env }),
		title: input.packageName,
		testId: 'package-app-landing',
		body: html`<p>
			This package app is hosted on its own site. Kody does not open it for you.
		</p>`,
		actions: [
			{
				href: input.appUrl,
				label: 'Open the app',
				variant: 'primary',
				testId: 'package-app-origin-link',
			},
			{
				href: input.packagePagePath,
				label: 'View the package on Kody',
				variant: 'secondary',
				testId: 'package-app-package-page-link',
			},
		],
		status: 200,
		headers,
	})
}

/**
 * The bare package-app origin serves no package code: it sends the bare origin
 * home and redirects legacy path-based package URLs to the owning user's
 * subdomain. Everything else fails closed.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */
async function handleApexRequest(input: {
	request: Request
	env: Env
	url: URL
	packagePath: PackageAppPath | null
	packageAppOrigin: string
}) {
	const { request, env, url, packagePath, packageAppOrigin } = input
	const health = handlePackageAppHostHealth({ request, env, url })
	if (health) return health
	if (packagePath) {
		const target = await buildHandoffHostedTarget({
			env,
			packageAppOrigin,
			packagePath,
			kodyId: packagePath.kodyId,
			url,
		})
		return redirectResponse({
			location: target.toString(),
			status: request.method === 'GET' || request.method === 'HEAD' ? 302 : 307,
		})
	}
	if (url.pathname === '/') {
		return redirectResponse({
			location: `${getAppBaseUrl({ env })}/`,
			status: 302,
		})
	}
	return createUnmatchedPackageAppPathResponse()
}

/**
 * Serve an internet-visible app to a visitor who is not acting as themselves
 * (no session, or a session that cannot run the app). Returns null when the
 * app is not internet-visible or has no approved commit. The handle, slug,
 * and approved-commit lookups are per-isolate freshness caches, so a warm
 * anonymous request reads nothing from storage.
 */
async function serveInternetVisiblePackageApp(input: {
	request: Request
	anonymousAssetRequest: boolean
	env: Env
	handle: string
	packagePath: PackageAppPath
	serverTiming: Array<ServerTimingEntry>
	admission?: PackageAppAdmissionRead
	/**
	 * Names a signed-in person who cannot run the app but signed in to it with
	 * Kody. They are served exactly like an anonymous visitor except that
	 * package code can read who they are. Grants nothing.
	 */
	resolveIdentity?: (
		kodyId: string,
	) => Promise<RuntimePackageAppIdentity | null>
	/**
	 * The signed-in person without identity, so serve can offer consent for
	 * optional executor needs. Never reaches package code.
	 */
	consentPrincipal?: RuntimePackageAppIdentity | null
}): Promise<Response | null> {
	const hostOrg = await pushServerTiming(input.serverTiming, 'org', () =>
		resolveHostAdmissionOrg(input.env, input.handle, input.admission),
	)
	if (!hostOrg) return null
	const lookup = await pushServerTiming(input.serverTiming, 'appSlug', () =>
		resolveHostAdmissionSlug(
			input.env,
			hostOrg.userId,
			input.packagePath.kodyId,
			input.admission,
		),
	)
	if (!lookup) return null
	const org = await currentPackageAppOwner(input.env, hostOrg, lookup)
	if (!org) return null
	const { savedPackage } = lookup
	const { admission } = input
	const readAdmissionForPackage = admission
		? async () => {
				const result = await admission.read()
				const current = result?.lookup?.savedPackage
				return current?.id === savedPackage.id &&
					current.userId === savedPackage.userId &&
					current.sourceId === savedPackage.sourceId
					? result
					: null
			}
		: undefined
	const {
		approvedPublishedCommit,
		resolvedManifestSource,
		artifactProjection,
	} = await pushServerTiming(input.serverTiming, 'approvedCommit', async () => {
		for (let attempt = 0; attempt < packageAppAdmissionAttempts; attempt++) {
			const revision = approvedCommitRevision()
			if (!admission || !readAdmissionForPackage) {
				const approvedPublishedCommit =
					await resolveInternetVisibleApprovedCommit({
						env: input.env,
						lookup,
					})
				return { approvedPublishedCommit }
			}
			if (!savedPackage.hasApp || !savedPackage.isInternetVisible) {
				return { approvedPublishedCommit: null }
			}
			const cachedApproval =
				!admission.current() && approvedCommitCache.get(savedPackage.id)
			const cachedApprovedCommit = cachedApproval ? await cachedApproval : null
			const cachedSource =
				cachedApprovedCommit && !admission.current()
					? await getCachedSourceRow({
							userId: savedPackage.userId,
							sourceId: savedPackage.sourceId,
						})
					: null
			const current =
				admission.current() ||
				!cachedApproval ||
				(cachedApprovedCommit && !cachedSource)
					? await readAdmissionForPackage()
					: null
			if (revision !== approvedCommitRevision()) continue
			const read = admission.current()
			if (read) {
				if (!current) return { approvedPublishedCommit: null }
				const commit = current.source ? current.approvedCommit : null
				const previous = approvedCommitCache.get(savedPackage.id)
				const sameCommit = previous && commit === (await previous)
				if (revision !== approvedCommitRevision()) continue
				if (
					Date.now() - read.startedAt >= invokeContractFreshnessTtlMs ||
					(!sameCommit &&
						approvedCommitCache.wasWrittenAfter(
							savedPackage.id,
							read.approvalVersion,
						))
				) {
					admission.discard()
					continue
				}
				if (!sameCommit && current.snapshotStartedAt === undefined) {
					approvedCommitCache.set(
						savedPackage.id,
						Promise.resolve(commit),
						read.startedAt,
					)
				}
				if (
					commit &&
					current.source &&
					current.snapshotStartedAt === undefined
				) {
					cacheSourceRow(current.source, read.sourceVersion, read.startedAt)
				}
				return {
					approvedPublishedCommit: commit,
					resolvedManifestSource: current?.source ?? undefined,
					artifactProjection: current?.artifacts,
				}
			}
			return {
				approvedPublishedCommit: cachedApprovedCommit,
				resolvedManifestSource: cachedSource || undefined,
			}
		}
		return { approvedPublishedCommit: null }
	})
	if (!approvedPublishedCommit) return null
	// Only an app that will actually serve pays the identity lookup.
	// The lookup only adds identity, so a failure serves the visitor anonymously.
	let identity: RuntimePackageAppIdentity | null = null
	try {
		identity = input.resolveIdentity
			? await pushServerTiming(input.serverTiming, 'identity', async () =>
					input.resolveIdentity
						? await input.resolveIdentity(
								lookup?.savedPackage.kodyId ?? input.packagePath.kodyId,
							)
						: null,
				)
			: null
	} catch (error) {
		console.warn('package-app-identity-lookup-failed', error)
	}
	const response = await servePackageAppRequest({
		request: input.request,
		env: input.env,
		owner: {
			userId: org.userId,
			username: org.username,
			email: '',
			displayName: org.displayName,
		},
		visitor: null,
		identity,
		consentPrincipal: identity ? null : (input.consentPrincipal ?? null),
		approvedPublishedCommit,
		...(admission?.boundPackageId || resolvedManifestSource
			? { resolvedSlug: lookup }
			: {}),
		...(resolvedManifestSource && { resolvedManifestSource }),
		...(artifactProjection && { artifactProjection }),
		anonymousAssetRequest: input.anonymousAssetRequest,
		packagePath:
			org === hostOrg
				? input.packagePath
				: { ...input.packagePath, username: org.username },
		serverTiming: input.serverTiming,
	})
	// A response that may name the visitor must never reach a shared cache.
	return deferPackageAppResponseRewrite(response, {
		cacheAudience: identity ? 'signed-in' : 'anonymous',
	})
}

/**
 * The identity-only visitor for an internet-visible serve: a live session
 * person who cannot run the app, but only while they hold a live Sign in with
 * Kody grant for it (the same bar `/-/auth/me` uses). A stale handoff session
 * from someone who lost access gets nothing.
 */
export async function resolvePackageAppIdentityOnlyVisitor(input: {
	env: Env
	authorized: AuthorizedPackageAppServe
	handle: string
	packagePath: PackageAppPath
	/** The saved package's kodyId, the key serve and the runtime read grants by. */
	kodyId?: string
}): Promise<RuntimePackageAppIdentity | null> {
	if (input.authorized.kind !== 'forbidden') return null
	const grant = await findLivePackageAppOauthGrant({
		db: input.env.APP_DB,
		personId: input.authorized.person.userId,
		orgUsername: input.handle.toLowerCase(),
		kodyId: buildPackageAppAuthSlug({
			kodyId: input.kodyId ?? input.packagePath.kodyId,
			appId: input.packagePath.appId,
		}),
	})
	if (!grant) return null
	void deferWork('package-app-grant-last-used-failed', () =>
		notePackageAppOauthGrantUse({ db: input.env.APP_DB, grant }),
	)
	return input.authorized.person
}

/**
 * Exchange an `appOpenLink` token for this app's host-only visit session
 * cookie, then redirect to the same address without the token. The link's
 * credential is authorized again here, so a link whose access was removed
 * since it was minted sets no cookie. A refused link is terminal even for
 * an internet-visible app: serving it anonymously would look like a
 * signed-in visit to the agent that opened it.
 */
async function exchangePackageAppOpenLink(input: {
	request: Request
	env: Env
	url: URL
	handle: string
	packagePath: PackageAppPath
	token: string
}) {
	const { request, env, url, handle, packagePath } = input
	const now = Date.now()
	const claims =
		request.method === 'GET' && input.token
			? await consumePackageAppOpenLinkToken({
					env,
					token: input.token,
					expected: {
						username: packagePath.username,
						// Bound to one app: a named app's link is `leaf@app`.
						kodyId: buildPackageAppAuthSlug(packagePath),
						host: url.host,
					},
					now,
				})
			: null
	const authorized = claims
		? await authorizePackageAppVisitorForOrg({
				env,
				stableUserId: claims.stableUserId,
				issuedAt: now,
				handle,
				kodyId: packagePath.kodyId,
				packageAppId: packagePath.appId,
				credential: claims.credential,
			})
		: null
	if (!claims || authorized?.kind !== 'ok') {
		if (authorized?.kind === 'forbidden') {
			logPackageAppAccessEvent({
				env,
				request,
				outcome: 'denied',
				visitorEmail: authorized.visitorEmail,
				orgHandle: handle,
				appSlug: packagePath.kodyId,
				reason: 'open link: no app:execute',
			})
		}
		return createOpenLinkRejectedResponse({ env, request })
	}
	logPackageAppAccessEvent({
		env,
		request,
		outcome: 'open-link-exchanged',
		visitorEmail: authorized.visitorEmail,
		orgHandle: handle,
		appSlug: packagePath.kodyId,
		reason: `${claims.credential.kind} credential${claims.credential.profileId ? `, profile ${claims.credential.profileId}` : ''}`,
	})
	return redirectResponse({
		location: withoutHandoffToken(url).toString(),
		status: 302,
		setCookie: [
			...(await createPackageAppSessionCookie({
				env,
				session: {
					stableUserId: claims.stableUserId,
					username: claims.username,
					credential: claims.credential,
					host: claims.host,
				},
				slug: buildPackageAppAuthSlug(packagePath),
				secure: isSecureRequest(request),
				expiresAt: now + packageAppOpenLinkSessionTtlMs,
				now,
			})),
			// A ticket left by a person's session on this host must not
			// outlive the switch to the agent's.
			await destroyPackageAppTicketCookie({
				env,
				slug: buildPackageAppAuthSlug(packagePath),
				secure: isSecureRequest(request),
			}),
		],
	})
}

/**
 * Shared tail of the per-user subdomain and app-level custom hostname:
 * exchange a handoff token for the host-only session cookie, authorize the
 * session visitor, and serve. A visitor without a usable session (or one who
 * cannot run the app) still gets an internet-visible app anonymously.
 */
async function servePackageAppForSession(input: {
	request: Request
	env: Env
	url: URL
	appBaseUrl: string
	handle: string
	packagePath: PackageAppPath
	admission?: PackageAppAdmissionRead
}) {
	const { request, env, url, appBaseUrl, handle, packagePath } = input
	const serverTiming = packageAppServerTiming()
	const openLinkToken = url.searchParams.get(packageAppOpenLinkQueryParam)
	if (openLinkToken !== null) {
		return await pushServerTiming(serverTiming, 'appOpenLink', () =>
			exchangePackageAppOpenLink({
				request,
				env,
				url,
				handle,
				packagePath,
				token: openLinkToken,
			}),
		)
	}
	const handoffToken = url.searchParams.get(packageAppHandoffQueryParam)
	if (handoffToken) {
		const now = Date.now()
		const claims = await pushServerTiming(serverTiming, 'appHandoff', () =>
			consumePackageAppHandoffToken({
				env,
				token: handoffToken,
				expected: {
					username: packagePath.username,
					kodyId: buildPackageAppAuthSlug(packagePath),
					...(request.headers.get('Sec-Fetch-Dest') === 'iframe' && {
						frameOrigin: url.origin,
					}),
				},
				now,
			}),
		)
		if (claims && !(await isPackageAppFrameRevoked(env, claims))) {
			const hostOrg = await resolvePackageAppOrgOwnerByHandle({ env, handle })
			const app =
				hostOrg &&
				(await resolveSavedPackageForPackageAppSlug({
					db: env.APP_DB,
					userId: hostOrg.userId,
					slug: buildPackageAppAuthSlug(packagePath),
				}))
			const org =
				hostOrg && (await currentPackageAppOwner(env, hostOrg, app || null))
			if (!org) {
				return createUnmatchedPackageAppPathResponse()
			}
			const packageId =
				app?.savedPackage.hasApp && !app.retired ? app.savedPackage.id : null
			if (
				await needsPackageAppRunConsentForPerson({
					db: env.APP_DB,
					packageId,
					appId: packagePath.appId,
					ownerId: org.userId,
					personId: personIdFromStored(claims.stableUserId),
				})
			) {
				if (!packageId) return createUnmatchedPackageAppPathResponse()
				const host = parsePackageAppRequestHost({ env, url })
				return packageAppRunConsentResponse({
					request,
					baseUrl: appBaseUrl,
					packagePath,
					fromAppHost:
						host?.kind === 'app-subdomain' ||
						(host?.kind === 'user-subdomain' &&
							packagePath.mount === 'custom-hostname'),
				})
			}
			recordRecapEvent(env, {
				orgId: org.userId,
				actorUserId: claims.stableUserId,
				eventType: 'app_open',
				entityId: packageId,
			})
			return redirectResponse({
				location: withoutHandoffToken(url).toString(),
				status: 302,
				setCookie: await createPackageAppSessionCookie({
					env,
					request,
					session: {
						stableUserId: claims.stableUserId,
						username: claims.username,
						...(claims.frame && { frame: claims.frame }),
					},
					slug: buildPackageAppAuthSlug(packagePath),
					secure: isSecureRequest(request),
					expiresAt: claims.sessionExpiresAt,
					now,
				}),
			})
		}
	}

	// A rejected frame launch must never resume an earlier account's visit.
	const rejectedFrame =
		handoffToken !== null && request.headers.get('Sec-Fetch-Dest') === 'iframe'
	const parsedSession = rejectedFrame
		? null
		: await pushServerTiming(serverTiming, 'appSession', () =>
				readPackageAppSession({
					request,
					env,
					slug: buildPackageAppAuthSlug(packagePath),
				}),
			)
	// If the browser blocked the frame cookie, offer the browser link even
	// when the public app could otherwise open anonymously.
	if (rejectedFrame || (!parsedSession && isFrameFromKody(request, env))) {
		return createPackageAppSessionRequiredResponse({
			env,
			request,
			appOriginUrl: buildAppOriginEntryUrl({
				env,
				appBaseUrl,
				packagePath,
				url,
			}),
			handoffPresented: rejectedFrame,
		})
	}

	// A token that reaches here is stale, forged, or for another package, so
	// it is still worthless, but it is still an internal auth artifact, and
	// package code has no business seeing one. Serve the request as if it
	// never carried a token, including when the parameter is present but empty.
	const servedRequest = url.searchParams.has(packageAppHandoffQueryParam)
		? new Request(withoutHandoffToken(url), request)
		: request
	const secure = isSecureRequest(request)
	// An agent's session is checked live on every request: a ticket carries
	// no credential, and profile grants and token scopes can change any time.
	const sessionCredential = parsedSession?.session.credential ?? null
	if (parsedSession && !sessionCredential) {
		const ticket = await pushServerTiming(serverTiming, 'appTicket', () =>
			readPackageAppTicket({
				request,
				env,
				host: url.host,
				slug: buildPackageAppAuthSlug(packagePath),
				session: {
					stableUserId: parsedSession.session.stableUserId,
					issuedAt: parsedSession.issuedAt,
				},
				embedded: Boolean(parsedSession.session.frame),
				secure,
			}),
		)
		if (ticket) {
			logSampledPackageAppTicketAllow({
				orgHandle: handle,
				appSlug: packagePath.kodyId,
				role: ticket.visitor.role,
			})
			const response = await servePackageAppRequest({
				request: servedRequest,
				env,
				owner: ticket.owner,
				visitor: ticket.visitor,
				visitSession: packageAppVisitSessionFor({
					parsed: parsedSession,
					handle,
					kodyId: packagePath.kodyId,
					packageAppId: packagePath.appId,
				}),
				packagePath: packagePathForOwner(packagePath, handle, ticket.owner),
				serverTiming,
			})
			return deferPackageAppResponseRewrite(response, {
				cacheAudience: 'signed-in',
			})
		}
	}
	const isAssetRead =
		(request.method === 'GET' || request.method === 'HEAD') &&
		parsePackageAppAssetRequestPath(packagePath.restPath) !== null
	const authorizeVisitor = isAssetRead
		? authorizePackageAppAssetVisitorForOrg
		: authorizePackageAppVisitorForOrg
	const authorized: AuthorizedPackageAppServe = parsedSession
		? await pushServerTiming(serverTiming, 'owner', () =>
				authorizeVisitor({
					env,
					stableUserId: parsedSession.session.stableUserId,
					issuedAt: parsedSession.issuedAt,
					handle,
					kodyId: packagePath.kodyId,
					packageAppId: packagePath.appId,
					credential: sessionCredential,
				}),
			)
		: { kind: 'session-required' }

	if (sessionCredential && authorized.kind === 'forbidden') {
		// A refused agent credential is not the person: it must not fall back
		// to their sign-in grant or consent on an internet-visible app.
		logPackageAppAccessEvent({
			env,
			request,
			outcome: 'denied',
			visitorEmail: authorized.visitorEmail,
			orgHandle: handle,
			appSlug: packagePath.kodyId,
			reason: 'open-link visit: no app:execute',
		})
		return createOpenLinkRejectedResponse({ env, request })
	}

	if (authorized.kind === 'ok') {
		const response = await servePackageAppRequest({
			request: servedRequest,
			env,
			owner: authorized.owner,
			visitor: authorized.visitor,
			visitSession: parsedSession
				? packageAppVisitSessionFor({
						parsed: parsedSession,
						handle,
						kodyId: packagePath.kodyId,
						packageAppId: packagePath.appId,
					})
				: null,
			packagePath: packagePathForOwner(packagePath, handle, authorized.owner),
			serverTiming,
			// Agents never give consent: a missing one is reported, not offered.
			...(authorized.agent ? { dispatch: { agent: true } } : {}),
		})
		if (response.headers.has(packageAppRunConsentRequiredHeader))
			return response
		if (authorized.agent) {
			return deferPackageAppResponseRewrite(response, {
				cacheAudience: 'signed-in',
			})
		}
		const ticketCookie = await mintPackageAppTicketCookie({
			env,
			host: url.host,
			slug: buildPackageAppAuthSlug(packagePath),
			sessionIssuedAt: authorized.sessionIssuedAt,
			embedded: Boolean(parsedSession?.session.frame),
			grant: {
				owner: authorized.owner,
				visitor: authorized.visitor,
				epoch: authorized.epoch,
			},
			secure,
		})
		logPackageAppAccessEvent({
			env,
			request,
			outcome: 'ticket-minted',
			visitorEmail: authorized.visitorEmail,
			orgHandle: handle,
			appSlug: packagePath.kodyId,
			reason: `role ${authorized.visitor.role ?? 'grant'}, epoch ${authorized.epoch}`,
		})
		return deferPackageAppResponseRewrite(response, {
			cacheAudience: 'signed-in',
			appendSetCookies: [ticketCookie],
		})
	}

	const anonymous = await serveInternetVisiblePackageApp({
		request: servedRequest,
		anonymousAssetRequest:
			!parsedSession && !url.searchParams.has(packageAppHandoffQueryParam),
		env,
		handle,
		packagePath,
		...(input.admission && { admission: input.admission }),
		serverTiming,
		resolveIdentity: (kodyId) =>
			resolvePackageAppIdentityOnlyVisitor({
				env,
				authorized,
				handle,
				packagePath,
				kodyId,
			}),
		consentPrincipal:
			authorized.kind === 'forbidden' ? authorized.person : null,
	})
	if (anonymous) return anonymous

	switch (authorized.kind) {
		case 'session-required':
			return createPackageAppSessionRequiredResponse({
				env,
				request,
				appOriginUrl: buildAppOriginEntryUrl({
					env,
					appBaseUrl,
					packagePath,
					url,
				}),
				handoffPresented: Boolean(handoffToken),
			})
		case 'forbidden':
			logPackageAppAccessEvent({
				env,
				request,
				outcome: 'denied',
				visitorEmail: authorized.visitorEmail,
				orgHandle: handle,
				appSlug: packagePath.kodyId,
				reason: 'no app:execute',
			})
			return redirectToPackagePage({ env, request, packagePath })
		default: {
			authorized satisfies never
			return createPackageAppSessionRequiredResponse({
				env,
				request,
				appOriginUrl: buildAppOriginEntryUrl({
					env,
					appBaseUrl,
					packagePath,
					url,
				}),
				handoffPresented: Boolean(handoffToken),
			})
		}
	}
}

/**
 * Sibling package-app subdomains are same-site, so until the package-app
 * domain is on the Public Suffix List a `SameSite=Lax` session cookie still
 * attaches to their cross-origin requests. A browser that holds sessions
 * for two accounts (shared machine, multiple sign-ins) could therefore let
 * one user's package code send a credentialed mutating request to another
 * user's app. CORS blocks the response, not the side effect. Mutating
 * browser requests must originate from this host itself; requests without
 * an `Origin` header (non-browser clients, synthetic dispatch) authenticate
 * through their own paths and are unaffected.
 *
 * OPTIONS is the CORS preflight and is not a mutation. It is forwarded to
 * the app, which answers with its own headers, or with a platform 204 when
 * the handler throws.
 *
 * A WebSocket upgrade is a GET, but CORS does not cover WebSockets: a
 * cross-origin page would get a full read/write socket. Upgrades get the same
 * Origin check as mutating methods.
 */
function rejectCrossOriginMutatingPackageAppRequest(input: {
	request: Request
	url: URL
	message: string
}): Response | null {
	if (
		(input.request.method === 'GET' &&
			!isWebSocketUpgradeRequest(input.request)) ||
		input.request.method === 'HEAD' ||
		input.request.method === 'OPTIONS'
	) {
		return null
	}
	const originHeader = input.request.headers.get('Origin')
	if (originHeader === null || originHeader === input.url.origin) return null
	return new Response(input.message, {
		status: 403,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

const packageAppHostHealthPath = `${packageAppHostSystemPrefix}/health`

/**
 * `/-/health` on a package-app host answers with the same report as the app
 * origin so deploy tooling can verify the SHA behind `*.kody.run`. Returns null
 * for every other request.
 */
function handlePackageAppHostHealth(input: {
	request: Request
	env: Env
	url: URL
}): Promise<Response> | null {
	if (input.url.pathname !== packageAppHostHealthPath) return null
	if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
		return null
	}
	return createHealthHandler(input.env)({ request: input.request })
}

/**
 * Root files on short-path package-app hosts (user subdomain and org custom
 * hostname): exact `/robots.txt` gets a platform default that allows all.
 * Unknown `/.well-known/...` is not answered here; it falls through to the
 * unmatched 404 (app-origin discovery docs are not invented on this host).
 */
function handlePackageAppHostRootFiles(input: {
	request: Request
	url: URL
}): Response | null {
	if (!isPackageAppHostRobotsTxtPath(input.url.pathname)) return null
	if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
		return new Response('Method Not Allowed', {
			status: 405,
			headers: {
				Allow: 'GET, HEAD',
				'Cache-Control': 'no-store',
				'Content-Type': 'text/plain; charset=utf-8',
			},
		})
	}
	const headers = {
		'Cache-Control': 'public, max-age=300',
		'Content-Type': 'text/plain; charset=utf-8',
		'x-kody-default': packageAppHostDefaultRobotsTxtHeader,
	}
	if (input.request.method === 'HEAD') {
		return new Response(null, { status: 200, headers })
	}
	return new Response(packageAppHostDefaultRobotsTxt, { status: 200, headers })
}

async function timePackageAppOauthHostAuth(input: {
	request: Request
	env: Env
	url: URL
}) {
	if (!isPackageAppOauthHostAuthPath(input.url.pathname)) return null
	return await pushServerTiming(packageAppServerTiming(), 'hostAuth', () =>
		handlePackageAppOauthHostAuth(input),
	)
}

async function handleUserSubdomainRequest(input: {
	request: Request
	env: Env
	url: URL
	username: string
	/**
	 * True only for `{username}.kody.run`. An org's custom hostname reuses this
	 * handler and keeps serving its apps by path: it is not the shared origin
	 * the cutover retires, and its apps have no host of their own under it.
	 */
	pathMountCutoverApplies?: boolean
	useEdgeAdmission?: boolean
}) {
	const { request, env, url, username } = input
	const health = handlePackageAppHostHealth({ request, env, url })
	if (health) return await health
	const rootFiles = handlePackageAppHostRootFiles({ request, url })
	if (rootFiles) return rootFiles
	const appBaseUrl = getAppBaseUrl({ env })
	const hostAuth = await timePackageAppOauthHostAuth({ request, env, url })
	if (hostAuth) return hostAuth
	const packagePath = parsePackageAppSubdomainPath({
		pathname: url.pathname,
		username,
	})

	if (!packagePath) {
		// Nothing first-party is reachable here. The bare subdomain is a
		// plausible typo or bookmark, so send it home; everything else fails
		// closed (including unknown /.well-known/... on this host).
		if (url.pathname === '/') {
			return redirectResponse({ location: `${appBaseUrl}/`, status: 302 })
		}
		return createUnmatchedPackageAppPathResponse()
	}

	// Resolve retired slugs before the legacy `/packages` HTML 308 so a
	// renamed leaf becomes one hop to `/{current}` instead of `/packages/old`
	// → `/{old}` → `/{current}`.
	// Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
	const admission = routingAdmission({
		env,
		url,
		packagePath,
		useEdgeAdmission: input.useEdgeAdmission,
	})
	const retiredRedirect = await pushServerTiming(
		packageAppServerTiming(),
		'retiredSlug',
		() =>
			redirectRetiredPackageAppSlug({
				env,
				url,
				packagePath,
				...(admission && { admission }),
				buildLocation: (currentSlug) =>
					buildPackageAppSubdomainPath({
						kodyId: currentSlug,
						appId: packagePath.appId,
						restPath:
							packagePath.restPath === '/' ? null : packagePath.restPath,
					}),
			}),
	)
	if (retiredRedirect) {
		// Still count legacy `/packages/{old}` hits when the retired slug
		// redirects in one hop to `/{current}` before the legacy handler runs.
		// Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
		if (isPackageAppLegacySubdomainMountPath(url.pathname)) {
			recordPackageAppLegacyMountHit({
				env,
				username: packagePath.username,
				kodyId: packagePath.kodyId,
				method: request.method,
				disposition: 'redirect',
			})
		}
		return retiredRedirect
	}

	// After cutover the path address only redirects, on every method, so no
	// app code runs on the owner's shared origin any more.
	const packageAppOrigin = getPackageAppBaseUrl({ env })
	const cutoverLocation =
		input.pathMountCutoverApplies && packageAppOrigin
			? buildPackageAppPathMountCutoverLocation({
					env,
					packageAppOrigin,
					packagePath,
					url,
				})
			: null
	if (cutoverLocation) {
		return redirectResponse({ location: cutoverLocation, status: 308 })
	}

	const legacyMount = maybeHandleLegacyPackageAppSubdomainMount({
		request,
		env,
		url,
		packagePath,
	})
	if (legacyMount) return legacyMount

	const crossOriginMutating = rejectCrossOriginMutatingPackageAppRequest({
		request,
		url,
		message:
			'Cross-origin mutating requests to a package-app subdomain are not allowed.',
	})
	if (crossOriginMutating) return crossOriginMutating

	return await servePackageAppForSession({
		request,
		env,
		url,
		appBaseUrl,
		handle: username,
		packagePath,
		...(admission && { admission }),
	})
}

/**
 * Serve the package bound to a verified custom hostname at the host root.
 * Session handoff matches the per-user subdomain: the cookie stays host-only
 * (`__Host-` prefix, no Domain), and a missing session links back to the
 * app-origin entry URL instead of redirecting.
 */
async function handleOrgCustomHostnameRequest(input: {
	request: Request
	env: Env
	url: URL
	mapping: VerifiedOrgCustomHostname
}) {
	const { request, env, url, mapping } = input
	const health = handlePackageAppHostHealth({ request, env, url })
	if (health) return await health
	const rootFiles = handlePackageAppHostRootFiles({ request, url })
	if (rootFiles) return rootFiles
	const appBaseUrl = getAppBaseUrl({ env })
	const hostAuth = await timePackageAppOauthHostAuth({ request, env, url })
	if (hostAuth) return hostAuth
	const packagePath = parsePackageAppSubdomainPath({
		pathname: url.pathname,
		username: mapping.username,
	})
	if (!packagePath) {
		if (url.pathname === '/') {
			return redirectResponse({ location: `${appBaseUrl}/`, status: 302 })
		}
		return createUnmatchedPackageAppPathResponse()
	}

	const slugLookup = await pushServerTiming(
		packageAppServerTiming(),
		'appSlug',
		() =>
			resolveSavedPackageForPackageAppSlug({
				db: env.APP_DB,
				userId: mapping.orgId,
				slug: buildPackageAppAuthSlug(packagePath),
			}),
	)
	// A package that moved to another org through an owner redirect is not
	// served here: this origin is shared by every app of the mapped org.
	if (
		!slugLookup ||
		slugLookup.savedPackage.userId !== mapping.orgId ||
		!slugLookup.savedPackage.hasApp ||
		slugLookup.savedPackage.isInternetVisible
	) {
		return createUnmatchedPackageAppPathResponse()
	}

	return await handleUserSubdomainRequest({
		request,
		env,
		url,
		username: mapping.username,
	})
}

async function handleCustomHostnameRequest(input: {
	request: Request
	env: Env
	url: URL
	mapping: VerifiedAppCustomHostname
	useEdgeAdmission?: boolean
}) {
	const { request, env, url, mapping } = input
	// VCS / scanner probes on a bound custom host never reach the app. Refuse
	// before session handoff and the metered entitlement seat-count gate.
	if (isPackageAppHostProbePath(url.pathname)) {
		return createUnmatchedPackageAppPathResponse()
	}
	const appBaseUrl = getAppBaseUrl({ env })
	const hostAuth = await timePackageAppOauthHostAuth({ request, env, url })
	if (hostAuth) return hostAuth
	const packagePath = parsePackageAppCustomHostnamePath({
		pathname: url.pathname,
		username: mapping.username,
		kodyId: mapping.kodyId,
		appId: mapping.appId,
	})

	const crossOriginMutating = rejectCrossOriginMutatingPackageAppRequest({
		request,
		url,
		message:
			'Cross-origin mutating requests to a package-app custom hostname are not allowed.',
	})
	if (crossOriginMutating) return crossOriginMutating

	return await servePackageAppForSession({
		request,
		env,
		url,
		appBaseUrl,
		handle: mapping.username,
		packagePath,
		admission: createPackageAppAdmissionRead({
			env,
			packagePath,
			boundPackageId: mapping.packageId,
			useEdgeAdmission: input.useEdgeAdmission,
		}),
	})
}

/**
 * One package app's own host, `{leaf}--{handle}.<package-app host>`. The host
 * label names the app, so the request path is the app path and the app is
 * mounted at `/`, exactly like an app-level custom hostname.
 */
async function handleAppSubdomainRequest(input: {
	request: Request
	env: Env
	url: URL
	username: string
	kodyId: string
	appId?: string | null
	packageAppOrigin: string
	useEdgeAdmission?: boolean
}) {
	const { request, env, url, username, kodyId, packageAppOrigin } = input
	const health = handlePackageAppHostHealth({ request, env, url })
	if (health) return await health
	if (isPackageAppHostProbePath(url.pathname)) {
		return createUnmatchedPackageAppPathResponse()
	}
	const appBaseUrl = getAppBaseUrl({ env })
	const hostAuth = await timePackageAppOauthHostAuth({ request, env, url })
	if (hostAuth) return hostAuth
	const packagePath = parsePackageAppCustomHostnamePath({
		pathname: url.pathname,
		username,
		kodyId,
		appId: input.appId,
	})
	const admission = routingAdmission({
		env,
		url,
		packagePath,
		useEdgeAdmission: input.useEdgeAdmission,
	})

	// A renamed leaf moves to another host, so the redirect is one absolute hop.
	const retiredRedirect = await pushServerTiming(
		packageAppServerTiming(),
		'retiredSlug',
		() =>
			redirectRetiredPackageAppSlug({
				env,
				url,
				packagePath,
				...(admission && { admission }),
				buildLocation: (currentSlug) => {
					const origin = buildPackageAppRootOrigin({
						packageAppOrigin,
						username,
						kodyId: currentSlug,
						appId: input.appId,
					})
					return origin ? `${origin}${url.pathname}` : url.pathname
				},
			}),
	)
	if (retiredRedirect) return retiredRedirect

	const crossOriginMutating = rejectCrossOriginMutatingPackageAppRequest({
		request,
		url,
		message:
			'Cross-origin mutating requests to a package-app host are not allowed.',
	})
	if (crossOriginMutating) return crossOriginMutating

	return await servePackageAppForSession({
		request,
		env,
		url,
		appBaseUrl,
		handle: username,
		packagePath,
		...(admission && { admission }),
	})
}

// First request this isolate serves through the package-app boundary: a cold
// start whose script load ran before any phase could start.
let workerIsolateServed = false

/**
 * Route a request according to the configured package-app origin.
 *
 * Returns `null` when a non-production deployment has no separate package-app
 * origin, or when the request is ordinary first-party traffic on the app origin.
 * A production package-app request with unsafe origin configuration fails closed.
 */
export async function handlePackageAppOriginRequest(
	request: Request,
	env: Env,
	ctx?: Pick<ExecutionContext, 'waitUntil'>,
	options?: {
		/** When the Worker received the request, so its pre-handler checks show as `pre`. */
		receivedAt?: number
		resolveCustomHostname?: ResolveVerifiedCustomHostname
		useEdgeAdmission?: boolean
	},
) {
	// One request context per package-app request so per-request memos (org
	// binding, handle) dedupe across the auth gate and serve. Audit rows and
	// access-decision writes run after the response via `ctx.waitUntil`.
	const startedAt = Date.now()
	const receivedAt = Math.min(options?.receivedAt ?? startedAt, startedAt)
	const url = new URL(request.url)
	const useEdgeAdmission =
		options?.useEdgeAdmission === true &&
		(request.method === 'GET' || request.method === 'HEAD') &&
		!request.headers.has('Cookie') &&
		!request.headers.has('Authorization')
	return await runWithDeferredWork(
		ctx ? (promise) => ctx.waitUntil(promise) : undefined,
		() =>
			runWithRequestContext(request, () => {
				// Every phase from here on lands in this list, and the boundary
				// reports whatever no phase covered as `unaccounted`.
				const serverTiming = packageAppServerTiming()
				if (!workerIsolateServed) {
					workerIsolateServed = true
					serverTiming.push({
						name: 'workerIsolate',
						durationMs: 0,
						desc: 'new',
					})
				}
				if (options?.receivedAt !== undefined) {
					recordServerTimingPhase(serverTiming, {
						name: 'pre',
						startedAt: receivedAt,
						endedAt: startedAt,
					})
				}
				return runWithPackageAppResponseRewrite(
					() =>
						dispatchPackageAppOriginRequest(
							request,
							env,
							options?.resolveCustomHostname,
							useEdgeAdmission,
						),
					// Serve, cache headers, and ticket cookies registered their
					// parts; this boundary adds its own and the response is
					// rewritten once.
					({ reported }) => {
						const endedAt = Date.now()
						serverTiming.push({
							name: 'unaccounted',
							durationMs: unaccountedServerTimingMs(serverTiming, {
								startedAt: receivedAt,
								endedAt,
							}),
						})
						serverTiming.push({
							name: 'total',
							durationMs: endedAt - receivedAt,
						})
						return {
							// servePackageAppRequest logs x-kody-runtime-run-id; a
							// browser on the package-app origin never sees it.
							stripRuntimeRunId: true,
							resourcePolicy: {
								requestHasCookies: Boolean(request.headers.get('Cookie')),
							},
							// Defense in depth for every package-app host response
							// (author apps, /-/ system routes, apex redirects): never
							// let Set-Cookie Domain cover the shared apex or another
							// tenant host.
							domainScrub: {
								responseHostname: url.hostname,
								packageAppApexHostnames: listPackageAppOrigins({ env }).map(
									(origin) => origin.hostname,
								),
							},
							serverTiming,
							// Serve already logs its own strips.
							onReport: reported
								? []
								: [
										(report) =>
											logPackageAppSetCookieDomainStripped({
												hostname: url.hostname,
												pathname: url.pathname,
												stripped: report.stripped,
												surface: 'package-app-origin',
											}),
									],
						}
					},
				)
			}),
	)
}

/**
 * The request's Server-Timing bag. Every package-app phase (host routing,
 * session, owner, serve) records here, and the origin boundary writes it once.
 */
function packageAppServerTiming(): Array<ServerTimingEntry> {
	return getRequestContext()?.serverTiming ?? []
}

async function dispatchPackageAppOriginRequest(
	request: Request,
	env: Env,
	resolveCustomHostname: ResolveVerifiedCustomHostname = () =>
		resolveVerifiedCustomHostnameIfEnabled(request, env),
	useEdgeAdmission?: boolean,
) {
	const preview = await handlePackagePreviewOrigin(request, env)
	if (preview) return preview
	const url = new URL(request.url)
	const requestHost = parsePackageAppRequestHost({ env, url })
	const packagePath = parsePackageAppPath(url.pathname)
	const configurationError = getPackageAppOriginConfigurationError(env)
	if (configurationError && (packagePath || requestHost)) {
		return createPackageAppOriginConfigurationErrorResponse(configurationError)
	}

	if (!requestHost) {
		const customHostname = await pushServerTiming(
			packageAppServerTiming(),
			'customHost',
			resolveCustomHostname,
		)
		if (customHostname) {
			if (customHostname.bindingKind === 'org') {
				return handleOrgCustomHostnameRequest({
					request,
					env,
					url,
					mapping: customHostname,
				})
			}
			return handleCustomHostnameRequest({
				request,
				env,
				url,
				mapping: customHostname,
				useEdgeAdmission,
			})
		}
	}

	const packageAppOrigin = getPackageAppBaseUrl({ env })
	const embedded =
		!requestHost &&
		!!packagePath &&
		url.searchParams.get('__kody_embed') === '1'
	if (embedded) {
		if (
			!packageAppOrigin ||
			!isPackageAppFrameRequest(request) ||
			!packagePath.openHandoff ||
			packagePath.restPath !== '/' ||
			url.searchParams.size !== 1
		) {
			return packageAppFrame(url, 'unavailable')
		}
		url.searchParams.delete('__kody_embed')
	}
	if (!packageAppOrigin) return null

	if (requestHost) {
		switch (requestHost.kind) {
			case 'apex':
				return handleApexRequest({
					request,
					env,
					url,
					packagePath,
					packageAppOrigin,
				})
			case 'user-subdomain': {
				const legacyRedirect = getPackageAppLegacySubdomainRedirect({
					request,
					env,
					requestHost,
				})
				if (legacyRedirect) return legacyRedirect
				if (
					url.pathname !== packageAppHostHealthPath &&
					(await pushServerTiming(packageAppServerTiming(), 'profileApp', () =>
						hasProfilePackageApp({ env, username: requestHost.username }),
					))
				) {
					return await handleAppSubdomainRequest({
						request,
						env,
						url,
						username: requestHost.username,
						kodyId: requestHost.username,
						packageAppOrigin,
						useEdgeAdmission,
					})
				}
				return await handleUserSubdomainRequest({
					request,
					env,
					url,
					username: requestHost.username,
					pathMountCutoverApplies: true,
					useEdgeAdmission,
				})
			}
			case 'app-subdomain': {
				const legacyRedirect = getPackageAppLegacySubdomainRedirect({
					request,
					env,
					requestHost,
				})
				if (legacyRedirect) return legacyRedirect
				// A profile package's primary app has one origin: the owner's bare
				// host. Its named apps keep `{app}--{leaf}--{handle}`.
				if (!requestHost.appId && isProfilePackage(requestHost)) {
					const profileOrigin = buildPackageAppRootOrigin({
						packageAppOrigin,
						username: requestHost.username,
						kodyId: requestHost.kodyId,
					})
					if (!profileOrigin) return createUnmatchedPackageAppPathResponse()
					return redirectResponse({
						location: `${profileOrigin}${url.pathname}${url.search}`,
						status: 308,
					})
				}
				return await handleAppSubdomainRequest({
					request,
					env,
					url,
					username: requestHost.username,
					kodyId: requestHost.kodyId,
					appId: requestHost.appId,
					packageAppOrigin,
					useEdgeAdmission,
				})
			}
			case 'unrecognized-subdomain':
				return createUnmatchedPackageAppPathResponse()
			default: {
				requestHost satisfies never
				return createUnmatchedPackageAppPathResponse()
			}
		}
	}
	if (!packagePath) return null

	return await handleAppOriginPackageAppPath({
		embedded,
		request,
		env,
		url,
		packagePath,
		packageAppOrigin,
	})
}
