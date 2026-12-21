/**
 * A package app that serves its pages with
 * `fetch(new URL(assetBasePath + '/…', request.url))` reads its own
 * platform-served files. Through the outbound gateway each such read spent a
 * daily outbound-fetch unit (uncached D1 quota reads) and then re-entered Kody
 * over the public network as a second request. A burst of page views (and of
 * scanner 404s, which can take three such reads each) multiplied both on the
 * shared APP_DB.
 *
 * The script that serves package apps registers its own HTTP handler here, and
 * the gateway hands a matching read straight to it. Every access decision is
 * the handler's, exactly as for the public request: only the outbound quota
 * and the network hop are skipped. `/_assets/*` never reaches author code, so
 * this cannot loop back into the app.
 */
/** The app's public origin and mount, from the worker's public context. */
export type PackageAppSelfFetch = {
	origin: string
	appBasePath: string
}

type SelfFetchHandler = (
	request: Request,
	env: Env,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
) => Promise<Response>

let handler: SelfFetchHandler | null = null

/**
 * Called once by the entry module whose `fetch` serves package-app hosts.
 * `null` clears it (tests).
 */
export function registerPackageAppSelfFetchHandler(
	serve: SelfFetchHandler | null,
) {
	handler = serve
}

/**
 * A GET/HEAD for `<appBasePath>/_assets/…` on the app's own origin. Anything
 * else (another host, another app's mount, a write) keeps the outbound path.
 */
export function isPackageAppSelfFetch(
	self: PackageAppSelfFetch,
	request: Request,
) {
	if (request.method !== 'GET' && request.method !== 'HEAD') return false
	let url: URL
	try {
		url = new URL(request.url)
	} catch {
		return false
	}
	if (url.origin !== self.origin) return false
	const prefix = `${self.appBasePath}/_assets/`
	return url.pathname.startsWith(prefix) && url.pathname.length > prefix.length
}

/**
 * The app host's answer to `request`, served in process. `null` when this
 * script does not serve package apps; the caller then fetches it as before.
 */
export async function dispatchPackageAppSelfFetch(input: {
	env: Env
	request: Request
	waitUntil: (promise: Promise<unknown>) => void
}) {
	if (!handler) return null
	return await handler(input.request, input.env, {
		waitUntil: input.waitUntil,
	})
}
