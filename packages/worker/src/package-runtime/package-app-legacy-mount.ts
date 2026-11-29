import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { acceptQuality } from '@kody-internal/shared/accept-header.ts'
import { buildPackageAppSubdomainPath } from '@kody-internal/shared/public-urls.ts'
import {
	isPackageAppHostNonLeafFirstSegment,
	isPackageAppLegacySubdomainMountPath,
} from '@kody-internal/shared/package-app-host-paths.ts'
import { packageAppHandoffQueryParam } from '#app/package-app-handoff.ts'
import type { PackageAppPath } from '#worker/package-runtime/package-app-serve.ts'

export const packageAppLegacyMountEventKind = 'legacy_package_mount'

export type PackageAppLegacyMountDisposition = 'redirect' | 'rewrite'

export type PackageAppLegacyMountEnv = {
	PACKAGE_APP_LEGACY_EVENTS?: AnalyticsEngineDataset
	WRANGLER_IS_LOCAL_DEV?: string
}

/**
 * Browser HTML navigations (GET/HEAD + Accept text/html) on the legacy
 * subdomain `/packages/{leaf}` mount permanently redirect to `/{leaf}`.
 * Other methods (assets, API, WebSocket upgrade probes, etc.) stay on a quiet
 * rewrite so dual-serve can soak without breaking clients.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */
export function shouldRedirectLegacyPackageAppSubdomainMount(
	request: Request,
): boolean {
	if (request.method !== 'GET' && request.method !== 'HEAD') return false
	const accept = request.headers.get('Accept') ?? ''
	return acceptQuality(accept, 'text/html') > 0
}

export function buildLegacyPackageAppSubdomainMountLocation(input: {
	url: URL
	packagePath: Pick<PackageAppPath, 'kodyId' | 'restPath'>
}) {
	const path = buildPackageAppSubdomainPath({
		kodyId: input.packagePath.kodyId,
		restPath:
			input.packagePath.restPath === '/' ? null : input.packagePath.restPath,
	})
	return `${path}${input.url.search}`
}

/**
 * Record one Analytics Engine point for a legacy `/packages/{leaf}` hit on a
 * user subdomain. Never throws. Skipped in local wrangler and when the binding
 * is absent.
 *
 * The `kody_package_app_legacy_events` dataset is bound on `kody-runtime`, the
 * Worker that serves package-app hosts. The removal window in #4119 counts
 * from the first recorded hit, not from a deploy: the dataset only exists once
 * a point is written.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */
export const recordPackageAppLegacyMountHit = Effect.fn(
	'package-app-legacy-mount.recordPackageAppLegacyMountHit',
)(function* (input: {
	env: PackageAppLegacyMountEnv
	username: string
	kodyId: string
	method: string
	disposition: PackageAppLegacyMountDisposition
}) {
	const events = input.env.PACKAGE_APP_LEGACY_EVENTS
	if (!events) return
	if (input.env.WRANGLER_IS_LOCAL_DEV === 'true') return
	yield* Effect.try({
		try: () =>
			events.writeDataPoint({
				indexes: [input.username],
				blobs: [
					packageAppLegacyMountEventKind,
					input.username,
					input.kodyId,
					input.method,
					input.disposition,
				],
				doubles: [1],
			}),
		catch: toEffectError,
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('package-app-legacy-mount-event-failed', error)
			}),
		),
	)
})

/**
 * When the request path is a legacy subdomain mount, instrument the hit and
 * either permanently redirect HTML GET/HEAD to the short path or return null
 * so the caller continues with a quiet rewrite.
 * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
 */
export const maybeHandleLegacyPackageAppSubdomainMount = Effect.fn(
	'package-app-legacy-mount.maybeHandleLegacyPackageAppSubdomainMount',
)(function* (input: {
	request: Request
	env: PackageAppLegacyMountEnv
	url: URL
	packagePath: PackageAppPath
}): Effect.fn.Return<Response | null> {
	if (!isPackageAppLegacySubdomainMountPath(input.url.pathname)) return null

	// Reserved / non-leaf names only route on the legacy mount (the short path
	// is a host root or prefix). Keep a quiet rewrite so HTML does not 308 to
	// a URL the serving side cannot mount.
	// Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
	const canUseShortPath = !isPackageAppHostNonLeafFirstSegment(
		input.packagePath.kodyId,
	)
	const redirect =
		canUseShortPath &&
		shouldRedirectLegacyPackageAppSubdomainMount(input.request)
	const disposition: PackageAppLegacyMountDisposition = redirect
		? 'redirect'
		: 'rewrite'
	yield* recordPackageAppLegacyMountHit({
		env: input.env,
		username: input.packagePath.username,
		kodyId: input.packagePath.kodyId,
		method: input.request.method,
		disposition,
	})
	if (!redirect) return null

	const location = buildLegacyPackageAppSubdomainMountLocation({
		url: input.url,
		packagePath: input.packagePath,
	})
	const cacheControl = input.url.searchParams.has(packageAppHandoffQueryParam)
		? 'private, no-store'
		: 'public, max-age=300'
	return new Response(null, {
		status: 308,
		headers: {
			Location: location,
			'Cache-Control': cacheControl,
			Vary: 'Accept',
		},
	})
})
