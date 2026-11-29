// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	desktopAssetDownloadUrl,
	desktopInstallerAsset,
	desktopReleasesLatestUrl,
	detectDesktopDownloadTarget,
	versionFromDesktopLatestLocation,
} from '#app/desktop-download.ts'

const assetRedirectHeaders = {
	'Cache-Control': 'private, max-age=300',
	'X-Robots-Tag': 'noindex, nofollow',
} as const

const fallbackRedirectHeaders = {
	'Cache-Control': 'private, no-store',
	'X-Robots-Tag': 'noindex, nofollow',
} as const

export function createDesktopDownloadHandler(
	options: {
		fetchLatestVersion?: () => Promise<string | null>
	} = {},
) {
	const fetchLatestVersion = options.fetchLatestVersion
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				if (request.method !== 'GET' && request.method !== 'HEAD') {
					return new Response('Method not allowed', { status: 405 as const })
				}
				const url = new URL(request.url)
				if (url.searchParams.get('page') === '1') {
					return redirect(desktopReleasesLatestUrl, fallbackRedirectHeaders)
				}
				const target = detectDesktopDownloadTarget({
					userAgent: request.headers.get('user-agent'),
					platform:
						url.searchParams.get('platform') ?? url.searchParams.get('os'),
					arch: url.searchParams.get('arch'),
				})
				if (!target) {
					return redirect(desktopReleasesLatestUrl, fallbackRedirectHeaders)
				}
				const version = yield* (
					fetchLatestVersion
						? outbound(
								'desktop-download.createDesktopDownloadHandler.fetchLatestVersion',
								() => fetchLatestVersion(),
								{ timeout: Duration.infinity },
							).pipe(Effect.mapError(outboundCause))
						: fetchDesktopLatestVersion()
				).pipe(Effect.catch(() => Effect.succeed(null)))
				if (!version) {
					return redirect(desktopReleasesLatestUrl, fallbackRedirectHeaders)
				}
				return redirect(
					desktopAssetDownloadUrl(desktopInstallerAsset(version, target)),
					assetRedirectHeaders,
				)
			}),
		)
}

const fetchDesktopLatestVersion = Effect.fn(
	'desktop-download.fetchDesktopLatestVersion',
)(function* (): Effect.fn.Return<string | null, unknown> {
	const response = yield* outbound(
		'desktop-download.fetchDesktopLatestVersion.fetch',
		(signal) =>
			fetch(desktopReleasesLatestUrl, {
				method: 'HEAD',
				headers: { 'User-Agent': 'kody.codes-download' },
				redirect: 'manual',
				signal,
			}),
		{ timeout: 5_000 },
	).pipe(Effect.mapError(outboundCause))
	return versionFromDesktopLatestLocation(response.headers.get('Location'))
})

function redirect(location: string, headers: Record<string, string>) {
	return new Response(null, {
		status: 302,
		headers: {
			...headers,
			Location: location,
		},
	})
}
