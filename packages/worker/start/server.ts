import { getGlobalStartContext } from '@tanstack/react-start'
import type {} from './request-context.ts'
import {
	createStartHandler,
	defaultStreamHandler,
	getResponseStatus,
} from '@tanstack/react-start/server'
import { isOnlyPermissionDenied } from '#universal/permission-denied.ts'
import { secureNativeResponse } from '../src/app/native-response-envelope.ts'
import {
	collectServerTiming,
	getRequestContext,
	recordServerTiming,
} from '../src/request-context.ts'
import { d1RoundTripServerTiming } from '../src/d1-round-trip-timing.ts'
import { isNonProductionRuntime } from '../src/app/deployment-env.ts'
import {
	roundTripServerTiming,
	roundTripTraceHeader,
	roundTripTraceHeaderName,
} from '../src/binding-round-trip-timing.ts'
import {
	d1UnavailableRetryAfterSeconds,
	isD1UnavailableDocumentFailure,
	logDocumentErrors,
} from '../src/app/document-error-log.ts'
import { applyServerTimingHeader } from '../src/server-timing.ts'
import { hasAccountSwitchMarker } from '#app/account-switch-cookies.ts'

const startHandler = createStartHandler(async (context) => {
	const nonce = getGlobalStartContext()?.nonce
	if (!nonce || context.router.options.ssr?.nonce !== nonce) {
		throw new Error('Document rendering requires its matching request nonce')
	}
	// Router answers 500 for any errored match; a permission denial is a 403.
	const denied = isOnlyPermissionDenied(
		context.router.state.matches
			.filter((match) => match.status === 'error')
			.map((match) => match.error),
	)
	const unavailable =
		!denied && isD1UnavailableDocumentFailure(context.router.state.matches)
	const status = denied ? 403 : unavailable ? 503 : getResponseStatus()
	if (!denied) logDocumentErrors(context.router.state.matches)
	const result = await defaultStreamHandler(context)
	const response = result instanceof Response ? result : result.response
	if (status === 200 || (response.status !== 200 && !denied && !unavailable))
		return result
	const headers = new Headers(response.headers)
	if (unavailable)
		headers.set('Retry-After', String(d1UnavailableRetryAfterSeconds))
	const withStatus = new Response(response.body, { status, headers })
	return result instanceof Response
		? withStatus
		: { ...result, response: withStatus }
})

export async function renderNativeDocument(
	request: Request,
	env: Env,
	documentFailure?: { status: 403 | 404 | 500 },
) {
	const nonce = crypto.randomUUID().replaceAll('-', '')
	const accountSwitch = await readDocumentAccountSwitch(request, env)
	const response = await recordServerTiming(
		'ssr',
		async () => renderStart(),
		request,
	)
	function renderStart() {
		return startHandler(request, {
			context: {
				nonce,
				env,
				documentFailure,
				accountSwitchEvent: accountSwitch?.event,
			},
		})
	}
	// An upgraded socket has immutable headers and no document timing.
	if (response.status === 101) return response
	const secured = secureNativeResponse(
		request,
		response,
		env,
		nonce,
		documentFailure,
	)
	if (
		accountSwitch &&
		secured.headers.get('Content-Type')?.startsWith('text/html')
	)
		secured.headers.append('Set-Cookie', accountSwitch.clearCookie)
	if (secured.status === 404) return secured
	applyServerTimingHeader(
		secured.headers,
		collectServerTiming(request, [
			...d1RoundTripServerTiming(getRequestContext(request)?.d1),
			...roundTripServerTiming(getRequestContext(request)?.roundTrips),
		]),
	)
	if (isNonProductionRuntime(env)) {
		secured.headers.set(
			roundTripTraceHeaderName,
			roundTripTraceHeader(getRequestContext(request)?.roundTrips),
		)
	}
	return secured
}

async function readDocumentAccountSwitch(request: Request, env: Env) {
	if (request.method !== 'GET' || !hasAccountSwitchMarker(request)) return null
	const [
		{ clearAccountSwitchMarker, readAccountSwitchMarker },
		{ setAuthSessionSecret },
		{ readLiveAuthSession },
	] = await Promise.all([
		import('#app/account-switch-cookies.ts'),
		import('#app/auth-session.ts'),
		import('#app/request-auth-cache.ts'),
	])
	setAuthSessionSecret(env.COOKIE_SECRET)
	const { parsed } = await readLiveAuthSession(request, env)
	// A pending verification can clear the active sign-in. Its signed marker
	// is bound to the signed-out state and cannot announce a later sign-in.
	const event = await readAccountSwitchMarker(
		request,
		env.COOKIE_SECRET,
		parsed?.sessionId ?? null,
	)
	return event
		? {
				event,
				clearCookie: await clearAccountSwitchMarker(request, env.COOKIE_SECRET),
			}
		: null
}

export default { fetch: startHandler }
