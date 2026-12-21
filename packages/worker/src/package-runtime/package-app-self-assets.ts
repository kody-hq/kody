import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { loadInvokeManifestSource } from '#worker/package-invocations/module-artifacts.ts'
import {
	parsePackageAppAssetRequestPath,
	servePackageAppAssetRequest,
} from './package-app-assets.ts'

/**
 * What a package app's gateway needs to answer the app's own `fetch()` of
 * `<origin><appBasePath>/_assets/…` in process. Set on the cached worker
 * template, which is keyed by the hosted URL and published commit, so a warm
 * isolate keeps props that match the code it runs.
 *
 * Apps that serve a prerendered site often proxy their own platform assets
 * (`fetch(packageContext.assetBasePath + '/index.html')`). Without this, each
 * of those reads took the outbound path: the daily outbound-fetch quota
 * (live D1 reads) and then a full public request back into Kody's app
 * serving (admission, audience check and more D1). One page view became two
 * or more D1-heavy requests, and a scanner 404 became four. A bot burst
 * overloaded APP_DB that way (2026-12-20, valleydesignbuild.com).
 */
export type PackageAppSelfAssets = {
	/** `https://host` the app is served on for this template. */
	origin: string
	/** Origin-relative mount ('' on a custom hostname). */
	appBasePath: string
	ownerId: string
	baseUrl: string
	savedPackage: {
		id: string
		kodyId: string
		sourceId: string
		publishedCommit: string
		manifestPath: string
		sourceRoot: string
		/**
		 * Digest when the template was built. An asset release can promote a
		 * new digest at the same commit, so a read prefers the live (cached)
		 * source row while it still serves this commit.
		 */
		assetsDigest: string | null
	}
	manifest: AuthoredPackageJson
}

/**
 * The asset path relative to `_assets/` when `request` is a plain read of
 * this app's own platform assets, else null (the fetch stays outbound).
 */
export function matchPackageAppSelfAssetRequest(
	selfAssets: PackageAppSelfAssets,
	request: Request,
): string | null {
	if (request.method !== 'GET' && request.method !== 'HEAD') return null
	let url: URL
	try {
		url = new URL(request.url)
	} catch {
		return null
	}
	if (url.origin !== selfAssets.origin) return null
	const base = selfAssets.appBasePath.replace(/\/+$/, '')
	if (base && !url.pathname.startsWith(`${base}/`)) return null
	return parsePackageAppAssetRequestPath(url.pathname.slice(base.length))
}

/**
 * Serve one self-asset read without the outbound gateway. The app reads
 * its own files at the commit it runs, so the live public-audience D1 check
 * that guards anonymous visitors does not apply: the app decides what it
 * returns to its visitor.
 */
export async function servePackageAppSelfAssetRequest(input: {
	env: Env
	selfAssets: PackageAppSelfAssets
	request: Request
	relativePath: string
}): Promise<Response> {
	const { env, selfAssets, request } = input
	const savedPackage = selfAssets.savedPackage
	const base = selfAssets.appBasePath.replace(/\/+$/, '')
	// Drop anything the caller sent beyond conditional and range headers.
	const headers = new Headers()
	for (const name of ['If-None-Match', 'Range', 'If-Range']) {
		const value = request.headers.get(name)
		if (value !== null) headers.set(name, value)
	}
	// Cached source row (no D1 while warm). When D1 cannot answer, serve the
	// release this build started with rather than failing the page.
	const source = await loadInvokeManifestSource({
		env,
		userId: selfAssets.ownerId,
		sourceId: savedPackage.sourceId,
	}).catch((error: unknown) => {
		console.warn('package-app-self-asset-source-read-failed', error)
		return null
	})
	const assetsDigest =
		source?.published_commit === savedPackage.publishedCommit
			? (source.assets_manifest_digest ?? null)
			: savedPackage.assetsDigest
	return await servePackageAppAssetRequest({
		request: new Request(request.url, { method: request.method, headers }),
		env,
		userId: selfAssets.ownerId,
		manifest: selfAssets.manifest,
		savedPackage: { ...savedPackage, assetsDigest },
		loadSourceFiles: async () =>
			(
				await loadServingPackageSourceBySourceId({
					env,
					baseUrl: selfAssets.baseUrl,
					userId: selfAssets.ownerId,
					sourceId: savedPackage.sourceId,
					commit: savedPackage.publishedCommit,
				})
			).files,
		// The self-fetch this replaces was an anonymous public request, so
		// history stays limited to public releases. The audience check is not
		// needed: the app runs the release whose assets it reads.
		publicHistoryOnly: true,
		publicImmutableAssets: false,
		audienceConfirmed: true,
		relativePath: input.relativePath,
		appBasePath: base,
		hostedUrl: `${selfAssets.origin}${base}`,
	})
}
