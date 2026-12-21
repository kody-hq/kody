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
 * and the network hop are skipped. A decodable `/_assets/<path>` never reaches
 * author code, so this cannot loop back into the app; anything else stays on
 * the outbound path.
 */
import { credentialClientHeaderName } from '#worker/credentials/credential-client-header.ts'
import { oauthGrantHeaderName } from '#mcp/oauth-grant-response.ts'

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

/** Headers the gateway acts on (see fetch-gateway.ts). */
const gatewayInstructionHeaders = [
	credentialClientHeaderName,
	oauthGrantHeaderName,
] as const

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
 * A plain GET/HEAD for `<appBasePath>/_assets/…` on the app's own origin.
 * Anything else keeps the outbound path: another host, another app's mount, a
 * write, a path the asset route cannot decode, or a request that carries
 * gateway credential instructions (they need the gateway's placement and its
 * fail-closed refusals).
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
	if (!url.pathname.startsWith(prefix) || url.pathname.length <= prefix.length)
		return false
	try {
		decodeURIComponent(url.pathname.slice(prefix.length))
	} catch {
		return false
	}
	return !gatewayInstructionHeaders.some((name) => request.headers.has(name))
}

/**
 * The app host's answer to `request`, served in process. `null` when this
 * script does not serve package apps, or when the answer is a redirect: the
 * caller then fetches it as before, so the app's `redirect` mode applies.
 */
export async function dispatchPackageAppSelfFetch(input: {
	env: Env
	request: Request
	waitUntil: (promise: Promise<unknown>) => void
}) {
	if (!handler) return null
	const response = await handler(input.request, input.env, {
		waitUntil: input.waitUntil,
	})
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel()
		return null
	}
	return response
}
