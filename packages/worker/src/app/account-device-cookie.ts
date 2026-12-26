import { createCookie } from 'remix/cookie'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { hostCookiesToRead } from '#app/auth-session.ts'
import { hashDeviceCode } from '#worker/oauth-device/device-grant.ts'
import {
	accountDeviceSignInCookieName,
	accountDeviceSignInCookieNameInsecure,
} from '#universal/oauth-paths.ts'

/** Full-account codes live half as long as CLI and app codes. */
export const accountDeviceCodeTtlSeconds = 5 * 60

function makeCookies(suffix: string, secret: string) {
	const shared = {
		httpOnly: true,
		sameSite: 'Lax' as const,
		path: '/',
		maxAge: accountDeviceCodeTtlSeconds,
		secrets: [secret],
	}
	return {
		secure: createCookie(accountDeviceSignInCookieName + suffix, {
			...shared,
			secure: true,
		}),
		insecure: createCookie(
			accountDeviceSignInCookieNameInsecure + suffix,
			shared,
		),
	}
}

let cachedCookies: {
	sourceSecret: string
	code: ReturnType<typeof makeCookies>
	browser: ReturnType<typeof makeCookies>
} | null = null

async function getCookies(env: Env) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for account device sign-in.')
	}
	if (cachedCookies?.sourceSecret === secret) return cachedCookies
	const [code, browser] = await Promise.all([
		sha256Base64Url(`kody-account-device-sign-in:v1:${secret}`),
		sha256Base64Url(`kody-account-device-browser:v1:${secret}`),
	])
	cachedCookies = {
		sourceSecret: secret,
		code: makeCookies('', code),
		browser: makeCookies('_browser', browser),
	}
	return cachedCookies
}

export async function serializeDeviceCookie(input: {
	env: Env
	secure: boolean
	deviceCode: string | null
}) {
	const cookies = (await getCookies(input.env)).code
	const cookie = input.secure ? cookies.secure : cookies.insecure
	return input.deviceCode
		? await cookie.serialize(input.deviceCode, {
				secure: input.secure,
				maxAge: accountDeviceCodeTtlSeconds,
			})
		: await cookie.serialize('', {
				secure: input.secure,
				maxAge: 0,
				expires: new Date(0),
			})
}

/** Keep this marker when a code is used. It lets sign-out find earlier
 * requests but never identifies which request to show or complete. */
export async function serializeAccountDeviceBrowser(
	env: Env,
	secure: boolean,
	browserId: string | null,
) {
	const cookies = (await getCookies(env)).browser
	const cookie = secure ? cookies.secure : cookies.insecure
	return browserId
		? cookie.serialize(browserId)
		: cookie.serialize('', { maxAge: 0, expires: new Date(0) })
}

export async function readAccountDeviceBrowser(request: Request, env: Env) {
	const header = request.headers.get('Cookie')
	if (!header?.includes(accountDeviceSignInCookieNameInsecure + '_browser='))
		return null
	const cookies = (await getCookies(env)).browser
	for (const cookie of hostCookiesToRead(request, cookies)) {
		const value = await cookie.parse(header)
		if (typeof value === 'string' && value) return value
	}
	return null
}

export async function readAccountDeviceCodeHash(request: Request, env: Env) {
	const header = request.headers.get('Cookie')
	if (!header?.includes(accountDeviceSignInCookieNameInsecure + '='))
		return null
	const cookies = (await getCookies(env)).code
	for (const cookie of hostCookiesToRead(request, cookies)) {
		const value = await cookie.parse(header)
		if (typeof value === 'string' && value.startsWith('kody_dc_'))
			return hashDeviceCode(value)
	}
	return null
}
