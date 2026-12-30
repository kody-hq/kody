import { packageAppOauthError } from './package-app-oauth-error.ts'
import { setResponseHeader } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'

export async function resolvePackageAppOauth(
	request: Request,
	allowConsentSkip: boolean,
	form?: FormData,
) {
	const { handlePackageAppOauthAuthorizeRequest } =
		await import('../../src/app/package-app-oauth-authorize.ts')
	return handlePackageAppOauthAuthorizeRequest(request, getStartRequestEnv(), {
		allowConsentSkip,
		form,
	})
}

/** Only the document protocol dispatch can skip consent and issue a code. */
export async function packageAppOauthAuthorizeDocument<T>({
	request,
	next,
}: {
	request: Request
	next: () => T
}) {
	try {
		const result = await resolvePackageAppOauth(request, true)
		if (result instanceof Response) return result
		setResponseHeader('Cache-Control', 'private, no-store')
		setResponseHeader('Referrer-Policy', 'no-referrer')
		return await next()
	} catch (error) {
		return packageAppOauthError(request, error)
	}
}

export async function packageAppOauthAuthorizePost({
	request,
}: {
	request: Request
}) {
	let form: FormData | undefined
	try {
		if (request.method === 'POST') form = await request.formData()
		const result = await resolvePackageAppOauth(request, true, form)
		if (!(result instanceof Response)) {
			throw new Error('Authorization decisions must return a protocol response')
		}
		// The plain HTML consent form (ADR 0094) lands on the app host's callback.
		// `form-action 'self'` blocks that redirect, so continue with a page.
		const { continueNavigationResponse, isCrossOriginRedirect } =
			await import('../../src/app/continue-navigation.ts')
		if (!isCrossOriginRedirect(result, request.url)) return result
		return continueNavigationResponse({
			location: result.headers.get('Location') ?? '/',
			setCookies: result.headers.getSetCookie(),
		})
	} catch (error) {
		return packageAppOauthError(request, error, form)
	}
}

export function rejectPackageAppOauthMethod() {
	return new Response('Method not allowed.', {
		status: 405,
		headers: { Allow: 'GET, HEAD, POST', 'Cache-Control': 'no-store' },
	})
}

export async function packageAppOauthHostAuth({
	request,
}: {
	request: Request
}) {
	const env = getStartRequestEnv()
	const { getPackageAppBaseUrl } = await import('../../src/app-base-url.ts')
	if (getPackageAppBaseUrl({ env }))
		return new Response('Not found.', { status: 404 })
	const { handlePackageAppOauthHostAuth } =
		await import('../../src/app/package-app-oauth-host-auth.ts')
	return (
		(await handlePackageAppOauthHostAuth({
			env,
			request,
			url: new URL(request.url),
		})) ?? new Response('Not found.', { status: 404 })
	)
}
