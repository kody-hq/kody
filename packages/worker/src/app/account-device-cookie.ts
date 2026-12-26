import { createCookie } from 'remix/cookie'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	hostCookiesToRead,
	isSecureRequest,
	rememberedSessionMaxAgeMs,
} from '#app/auth-session.ts'
import { hashDeviceCode } from '#worker/oauth-device/device-grant.ts'
import {
	accountDeviceSignInCookieName,
	accountDeviceSignInCookieNameInsecure,
} from '#universal/oauth-paths.ts'

/** Full-account codes live half as long as CLI and app codes. */
export const accountDeviceCodeTtlSeconds = 5 * 60
// A redirect has five minutes to request a code. That code has another
// five to issue a session. Allow for rounding to whole seconds.
const deviceSignOutWindowSeconds = 2 * accountDeviceCodeTtlSeconds + 1
export const deviceBrowserLifetimeSeconds =
	deviceSignOutWindowSeconds + rememberedSessionMaxAgeMs / 1000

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
	browserSecret: string
	signOut: ReturnType<typeof makeCookies>
} | null = null

async function getCookies(env: Env) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for account device sign-in.')
	}
	if (cachedCookies?.sourceSecret === secret) return cachedCookies
	const [code, browserSecret, signOut] = await Promise.all([
		sha256Base64Url(`kody-account-device-sign-in:v1:${secret}`),
		sha256Base64Url(`kody-account-device-browser:v1:${secret}`),
		sha256Base64Url(`kody-account-device-sign-out:v1:${secret}`),
	])
	cachedCookies = {
		sourceSecret: secret,
		code: makeCookies('', code),
		browserSecret,
		signOut: makeCookies('_signed_out', signOut),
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

function browserCookie(secret: string, secure: boolean, slot: string) {
	const cookies = makeCookies('_browser' + slot, secret)
	return secure ? cookies.secure : cookies.insecure
}

type DeviceBrowser = {
	id: string
	slot: string
	confirm: string
	startBy: number
	/** A new form submission after the browser missed a sign-out response. */
	recoveredFrom?: string
}

/** Full sign-out reserves the next group before any device redirect. The
 * next sign-out can therefore retire it even if that redirect is delayed. */
export async function readAccountDeviceEpoch(request: Request, env: Env) {
	const header = request.headers.get('Cookie')
	if (!header?.includes(accountDeviceSignInCookieNameInsecure + '_signed_out='))
		return null
	const { signOut } = await getCookies(env)
	const cookie = isSecureRequest(request) ? signOut.secure : signOut.insecure
	const id = await cookie.parse(header)
	return typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id) ? id : null
}

export async function reserveAccountDeviceGroup(request: Request, env: Env) {
	const { signOut } = await getCookies(env)
	const cookie = isSecureRequest(request) ? signOut.secure : signOut.insecure
	return cookie.serialize(crypto.randomUUID(), {
		maxAge: deviceSignOutWindowSeconds,
	})
}

/** Two tabs may both open the first form before either response arrives.
 * Keep distinct names so neither reply can erase the other's sign-out key.
 * Once a tab sees both, use the same group regardless of cookie order. */
export async function readAccountDeviceBrowsers(request: Request, env: Env) {
	const header = request.headers.get('Cookie') ?? ''
	const browsers: Array<DeviceBrowser> = []
	const secure = isSecureRequest(request)
	const prefix =
		(secure
			? accountDeviceSignInCookieName
			: accountDeviceSignInCookieNameInsecure) + '_browser'
	if (!header.includes(prefix)) return browsers
	const { browserSecret } = await getCookies(env)
	const now = Math.floor(Date.now() / 1000)
	for (const pair of header.split(';')) {
		const name = pair.trimStart().split('=', 1)[0]!
		if (!name.startsWith(prefix)) continue
		const slot = name.slice(prefix.length)
		if (slot && !/^_[a-f0-9-]{36}$/.test(slot)) continue
		const value = await browserCookie(browserSecret, secure, slot).parse(header)
		if (typeof value !== 'string' || !value) continue
		// A previous Worker used one fixed name and signed only the group ID.
		if (!slot && /^[a-f0-9-]{36}$/.test(value)) {
			browsers.push({ id: value, slot, confirm: '', startBy: 0 })
			continue
		}
		const [id, issued, confirm, recoveredFrom] = value.split('.')
		if (!id || '_' + id !== slot || !confirm || !issued) continue
		const at = Number(issued)
		if (!Number.isSafeInteger(at) || at + deviceBrowserLifetimeSeconds <= now)
			continue
		browsers.push({
			id,
			slot,
			confirm,
			startBy: at + accountDeviceCodeTtlSeconds,
			recoveredFrom,
		})
	}
	return browsers.sort((a, b) => a.id.localeCompare(b.id))
}

/** Confirm receipt before allocating a code, including with JavaScript off. */
export async function issueAccountDeviceBrowser(
	request: Request,
	env: Env,
	previous: Pick<DeviceBrowser, 'id' | 'confirm'> | null,
	at: number,
	recoveredFrom?: string,
) {
	const { browserSecret } = await getCookies(env)
	const secure = isSecureRequest(request)
	const id = previous?.id ?? crypto.randomUUID()
	// Concurrent refreshes overwrite the same cookie. Give them the same
	// confirmation, but rotate it on the next refresh or full sign-out.
	const confirm = previous
		? await sha256Base64Url(
				`kody-account-device-confirm:v1:${id}:${previous.confirm}`,
			)
		: crypto.randomUUID()
	const cookie = await browserCookie(browserSecret, secure, '_' + id).serialize(
		[id, at, confirm, recoveredFrom].join('.'),
		{ maxAge: deviceBrowserLifetimeSeconds },
	)
	return { cookie, confirm }
}

export async function clearAccountDeviceBrowsers(
	request: Request,
	env: Env,
	browsers: Array<DeviceBrowser>,
) {
	const { browserSecret } = await getCookies(env)
	const secure = isSecureRequest(request)
	return Promise.all([
		reserveAccountDeviceGroup(request, env),
		...browsers.map(({ slot }) =>
			browserCookie(browserSecret, secure, slot).serialize('', {
				maxAge: 0,
				expires: new Date(0),
			}),
		),
	])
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
