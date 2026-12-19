import { getStartRequestEnv } from './request-env.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

// Server route handlers for `/device`. Kept apart from the `loadDevicePage`
// server function so the client build can drop this module (and the worker
// code it imports) along with the route's `server.handlers`.

function isSameOriginPost(request: Request) {
	const origin = request.headers.get('Origin')
	const requestOrigin = new URL(request.url).origin
	if (origin) return origin === requestOrigin
	const site = request.headers.get('Sec-Fetch-Site')
	return site === 'same-origin'
}

function seeOther(location: URL, setCookie?: string) {
	const headers = new Headers({
		Location: `${location.pathname}${location.search}`,
		'Cache-Control': 'no-store',
	})
	if (setCookie) headers.set('Set-Cookie', setCookie)
	return new Response(null, { status: 303, headers })
}

/** `POST /device`: Approve or Deny from the consent form. */
export async function handleDevicePost({ request }: { request: Request }) {
	const [
		{ setAuthSessionSecret, isSecureRequest },
		{ readAuthenticatedAppUser },
		{ decideDeviceAuthorizationForPerson },
		{ discardUnreadRequestBody },
		{ createFlowCompletionCookie },
		{ readOAuthProfileForm },
	] = await Promise.all([
		import('../../src/app/auth-session.ts'),
		import('../../src/app/authenticated-user.ts'),
		import('../../src/oauth-device/verification.ts'),
		import('../../src/request-body.ts'),
		import('../../src/app/flow-completion-cookie.ts'),
		import('../../src/profiles/oauth-binding.ts'),
	])
	if (!isSameOriginPost(request)) {
		await discardUnreadRequestBody(request)
		return new Response('Forbidden', { status: 403 })
	}
	const env = getStartRequestEnv()
	setAuthSessionSecret(env.COOKIE_SECRET)
	const contentType = mediaType(request.headers.get('Content-Type'))
	const form =
		contentType === 'application/x-www-form-urlencoded'
			? await request.formData().catch(() => null)
			: null
	if (!form) {
		await discardUnreadRequestBody(request)
		return new Response('Unsupported form submission', { status: 415 })
	}
	const userCode = String(form.get('user_code') ?? '').trim()
	const decisionValue = String(form.get('decision') ?? '')
	const orgValue = String(form.get('org') ?? '').trim()
	const location = new URL('/device', request.url)
	const user = await readAuthenticatedAppUser(request, env)
	if (!user) {
		if (userCode) location.searchParams.set('user_code', userCode)
		return seeOther(location)
	}
	if (decisionValue !== 'approve' && decisionValue !== 'deny') {
		return new Response('Unknown decision', { status: 400 })
	}
	const result = await decideDeviceAuthorizationForPerson({
		request,
		env,
		user: { personId: user.mcpUser.userId, email: user.email },
		userCode,
		decision: decisionValue,
		orgSlug: orgValue || null,
		requireSingleOrg: form.get('workspace_access') === 'single',
		profileId: readOAuthProfileForm(form),
		confirmFullAccount: form.get('confirm') === 'full_account',
	})
	if (result.kind === 'approved' || result.kind === 'denied') {
		location.searchParams.set('result', result.kind)
		if (result.account) location.searchParams.set('kind', 'account')
		return seeOther(
			location,
			await createFlowCompletionCookie({
				env,
				secure: isSecureRequest(request),
				completion: {
					flow: 'device',
					result: result.kind,
					target: result.account ? 'account' : 'cli',
				},
			}),
		)
	}
	if (userCode) location.searchParams.set('user_code', userCode)
	location.searchParams.set('error', result.kind)
	return seeOther(location)
}

export function rejectDeviceMethod() {
	return new Response('Method not allowed', {
		status: 405,
		headers: { Allow: 'GET, POST' },
	})
}
