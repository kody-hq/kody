import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getAppBaseUrl, getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import {
	lookupVerifiedAppCustomHostnameForPackage,
	lookupVerifiedOrgCustomHostnameForPackage,
} from '#worker/package-app-custom-hostnames/lookup.ts'
import {
	isPackageAppOauthCallbackPathname,
	packageAppOauthLegacyPaths,
	packageAppOauthPaths,
} from '#universal/package-app-oauth-paths.ts'
import {
	buildPackageAppRootOrigin,
	buildPackageAppSubdomainUrl,
} from '@kody-internal/shared/public-urls.ts'
import type { PackageAppOauthClientId } from '#app/package-app-oauth-client-id.ts'

/**
 * Redirect URIs for package-app OAuth are not registered. They must be the
 * platform callback on an origin that already serves this package:
 * the owner's `*.kody.run` (or local) subdomain, the app's own
 * `{leaf}--{handle}` host on that domain, a verified app custom
 * hostname, a verified org custom hostname (private apps), or — when
 * `PACKAGE_APP_BASE_URL` is unset (preview / path-based inline serving) —
 * the app origin itself.
 */

function normalizeCallbackUrl(raw: string): URL | null {
	const url = URL.parse(raw)
	if (!url) return null
	if (url.username || url.password) return null
	if (url.hash) return null
	if (url.search) return null
	if (!isPackageAppOauthCallbackPathname(url.pathname)) return null
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
	// http only for local package-app hosts (*.localhost).
	if (url.protocol === 'http:') {
		const host = url.hostname.toLowerCase()
		if (host !== 'localhost' && !host.endsWith('.localhost')) return null
	}
	return url
}

const callbackPathnames = [
	packageAppOauthPaths.callback,
	packageAppOauthLegacyPaths.callback,
] as const

function pushCallbackUrls(allowed: Array<string>, origin: string) {
	for (const pathname of callbackPathnames) {
		allowed.push(`${origin}${pathname}`)
	}
}

export const listAllowedPackageAppOauthRedirectUris = Effect.fn(
	'package-app-oauth-redirect-uris.listAllowedPackageAppOauthRedirectUris',
)(function* (input: {
	env: Env
	client: PackageAppOauthClientId
	requestUrl?: string | URL | null
}): Effect.fn.Return<Array<string>, unknown> {
	const allowed: Array<string> = []
	const packageAppOrigin = getPackageAppBaseUrl({ env: input.env })
	if (packageAppOrigin) {
		yield* Effect.sync(() => {
			const subdomain = new URL(
				buildPackageAppSubdomainUrl({
					packageAppOrigin,
					username: input.client.username,
					kodyId: input.client.kodyId,
				}),
			)
			pushCallbackUrls(allowed, subdomain.origin)
			const appHostOrigin = buildPackageAppRootOrigin({
				packageAppOrigin,
				username: input.client.username,
				kodyId: input.client.kodyId,
			})
			if (appHostOrigin) pushCallbackUrls(allowed, appHostOrigin)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					// Ignore unparsable package-app origin.
				}),
			),
		)
	} else {
		// Preview and other non-production envs leave PACKAGE_APP_BASE_URL
		// unset and serve package apps inline on the app origin. Consent still
		// needs an allowlisted callback on that same origin.
		yield* Effect.sync(() => {
			const appOrigin = new URL(
				getAppBaseUrl({
					env: input.env,
					requestUrl: input.requestUrl,
				}),
			).origin
			pushCallbackUrls(allowed, appOrigin)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					// Ignore unparsable app origin.
				}),
			),
		)
	}

	const appMapping = yield* legacy(
		'lookup.lookupVerifiedAppCustomHostnameForPackage',
		() =>
			lookupVerifiedAppCustomHostnameForPackage({
				db: input.env.APP_DB,
				username: input.client.username,
				kodyId: input.client.kodyId,
			}),
	)
	if (appMapping) {
		pushCallbackUrls(allowed, `https://${appMapping.hostname}`)
	}

	const orgMapping = yield* legacy(
		'lookup.lookupVerifiedOrgCustomHostnameForPackage',
		() =>
			lookupVerifiedOrgCustomHostnameForPackage({
				db: input.env.APP_DB,
				username: input.client.username,
				kodyId: input.client.kodyId,
			}),
	)
	if (orgMapping) {
		pushCallbackUrls(allowed, `https://${orgMapping.hostname}`)
	}

	return allowed
})

export const isAllowedPackageAppOauthRedirectUri = Effect.fn(
	'package-app-oauth-redirect-uris.isAllowedPackageAppOauthRedirectUri',
)(function* (input: {
	env: Env
	client: PackageAppOauthClientId
	redirectUri: string
	requestUrl?: string | URL | null
}): Effect.fn.Return<boolean, unknown> {
	const normalized = normalizeCallbackUrl(input.redirectUri)
	if (!normalized) return false
	const allowed = yield* listAllowedPackageAppOauthRedirectUris({
		env: input.env,
		client: input.client,
		requestUrl: input.requestUrl,
	})
	const candidate = normalized.toString().replace(/\/$/, '')
	return allowed.some((entry) => entry.replace(/\/$/, '') === candidate)
})
