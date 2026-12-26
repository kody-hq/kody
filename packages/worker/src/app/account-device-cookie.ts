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

const cookieSecretPurpose = 'kody-account-device-sign-in:v1'

let cachedCookies: {
	sourceSecret: string
	secure: ReturnType<typeof createCookie>
	insecure: ReturnType<typeof createCookie>
} | null = null

async function getCookies(env: Env) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for account device sign-in.')
	}
	if (cachedCookies?.sourceSecret === secret) return cachedCookies
	const derived = await sha256Base64Url(`${cookieSecretPurpose}:${secret}`)
	const shared = {
		httpOnly: true,
		sameSite: 'Lax' as const,
		path: '/',
		maxAge: accountDeviceCodeTtlSeconds,
		secrets: [derived],
	}
	cachedCookies = {
		sourceSecret: secret,
		secure: createCookie(accountDeviceSignInCookieName, {
			...shared,
			secure: true,
		}),
		insecure: createCookie(accountDeviceSignInCookieNameInsecure, shared),
	}
	return cachedCookies
}

export async function serializeDeviceCookie(input: {
	env: Env
	secure: boolean
	deviceCode: string | null
}) {
	const cookies = await getCookies(input.env)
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

export async function readAccountDeviceCodeHash(request: Request, env: Env) {
	const header = request.headers.get('Cookie')
	if (!header?.includes(accountDeviceSignInCookieNameInsecure + '='))
		return null
	const cookies = await getCookies(env)
	for (const cookie of hostCookiesToRead(request, cookies)) {
		const value = await cookie.parse(header)
		if (typeof value === 'string' && value.startsWith('kody_dc_'))
			return hashDeviceCode(value)
	}
	return null
}
