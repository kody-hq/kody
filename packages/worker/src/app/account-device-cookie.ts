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

// A renewal can be issued on the last day of the current sign-in and
// arrive after it expires. Keep its sign-out key through both lifetimes.
const renewalLifetimeSeconds = 2 * (rememberedSessionMaxAgeMs / 1000) + 1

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
	issuedAt: number
	/** A sign-out key only. It never confirms a device request. */
	reservation?: string
	/** A new form submission after the browser missed a sign-out response. */
	recoveredFrom?: string
	/** Reservation IDs the sign-in page already saw complete. */
	completedSignOuts?: ReadonlySet<string>
}

// Two sign-outs can share a device group. Track each confirmation separately
// so finishing one doesn't hide the other from a new sign-in page.
export function deviceSignOutKey(reservation: string) {
	return 'sign-out:' + reservation
}

/** Full sign-out reserves the next group before any device redirect. The
 * next sign-out can therefore retire it even if that redirect is delayed. */
export async function readAccountDeviceEpoch(request: Request, env: Env) {
	const header = request.headers.get('Cookie')
	if (!header?.includes(accountDeviceSignInCookieNameInsecure + '_signed_out='))
		return null
	const { signOut } = await getCookies(env)
	const cookie = isSecureRequest(request) ? signOut.secure : signOut.insecure
	const value = await cookie.parse(header)
	if (typeof value !== 'string') return null
	const match = /^([a-f0-9-]{36})(\.pending)?$/.exec(value)
	return match ? { id: match[1]!, pending: !!match[2] } : null
}

export async function reserveAccountDeviceGroup(
	request: Request,
	env: Env,
	id: string,
) {
	const { browserSecret, signOut } = await getCookies(env)
	const secure = isSecureRequest(request)
	const cookie = secure ? signOut.secure : signOut.insecure
	// Two tabs can share a group but finish at different times. Give each
	// POST its own cookie so one reply cannot clear the other's key.
	const reservation = crypto.randomUUID()
	const options = { maxAge: deviceSignOutWindowSeconds }
	const cookies = await Promise.all([
		cookie.serialize(id + '.pending', options),
		browserCookie(browserSecret, secure, '_pending_' + reservation).serialize(
			['pending', reservation, id].join('.'),
			options,
		),
	])
	return { reservation, cookies }
}

/** Two tabs may both open the first form before either response arrives.
 * Keep distinct names so neither reply can erase the other's sign-out key.
 * Once a tab sees both, use the same group regardless of cookie order. */
export async function readAccountDeviceBrowsers(
	request: Request,
	env: Env,
	options: { forSignOut?: boolean } = {},
) {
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
		const renewal = options.forSignOut && /^_renewal_[a-f0-9-]{36}$/.test(slot)
		const pending = /^_pending_([a-f0-9-]{36})$/.exec(slot)
		if (slot && !renewal && !pending && !/^_[a-f0-9-]{36}$/.test(slot)) continue
		const value = await browserCookie(browserSecret, secure, slot).parse(header)
		if (typeof value !== 'string' || !value) continue
		if (pending) {
			const [kind, reservation, id] = value.split('.')
			if (kind === 'pending' && reservation === pending[1] && id)
				browsers.push({ id, slot, confirm: '', issuedAt: 0, reservation })
			continue
		}
		// A previous Worker used one fixed name and signed only the group ID.
		if (!slot && /^[a-f0-9-]{36}$/.test(value)) {
			browsers.push({ id: value, slot, confirm: '', issuedAt: 0 })
			continue
		}
		const [id, issued, confirm, recoveredFrom, ...completedSignOuts] =
			value.split('.')
		const at = Number(issued)
		if (!id || !Number.isSafeInteger(at)) continue
		if (renewal) {
			if ('_renewal_' + id === slot && at + renewalLifetimeSeconds > now)
				browsers.push({ id, slot, confirm: '', issuedAt: 0 })
			continue
		}
		if (
			'_' + id !== slot ||
			!confirm ||
			at + deviceBrowserLifetimeSeconds <= now
		)
			continue
		browsers.push({
			id,
			slot,
			confirm,
			issuedAt: at,
			recoveredFrom,
			completedSignOuts: new Set(completedSignOuts),
		})
	}
	return browsers.sort((a, b) => a.id.localeCompare(b.id))
}

/** Keep the group available to full sign-out without refreshing or
 * overwriting the short-lived confirmation used to request a new code. */
export async function rememberDeviceSignOutGroup(
	request: Request,
	env: Env,
	id: string,
) {
	const { browserSecret } = await getCookies(env)
	return browserCookie(
		browserSecret,
		isSecureRequest(request),
		'_renewal_' + id,
	).serialize([id, Math.floor(Date.now() / 1000)].join('.'), {
		maxAge: renewalLifetimeSeconds,
	})
}

/** Confirm receipt before allocating a code, including with JavaScript off. */
export async function issueAccountDeviceBrowser(
	request: Request,
	env: Env,
	previous: Pick<DeviceBrowser, 'id' | 'confirm' | 'completedSignOuts'> | null,
	at: number,
	recoveredFrom?: string,
	completedSignOuts: Array<string> = [],
) {
	const { browserSecret } = await getCookies(env)
	const secure = isSecureRequest(request)
	const id = previous?.id ?? crypto.randomUUID()
	// A cookie can expire between two tabs refreshing the same marker.
	// Only newly completed sign-outs distinguish their confirmations.
	const newlyCompleted = completedSignOuts
		.filter((reservation) => !previous?.completedSignOuts?.has(reservation))
		.sort()
	const confirm = previous
		? await sha256Base64Url(
				`kody-account-device-confirm:v1:${id}:${previous.confirm}:${newlyCompleted.join(',')}`,
			)
		: crypto.randomUUID()
	const cookie = await browserCookie(browserSecret, secure, '_' + id).serialize(
		[id, at, confirm, recoveredFrom, ...completedSignOuts].join('.'),
		{ maxAge: deviceBrowserLifetimeSeconds },
	)
	return { cookie, confirm, id }
}

export async function clearAccountDeviceBrowsers(
	request: Request,
	env: Env,
	browsers: Array<DeviceBrowser>,
) {
	const { browserSecret, signOut } = await getCookies(env)
	const secure = isSecureRequest(request)
	const epoch = secure ? signOut.secure : signOut.insecure
	const confirmed = new URL(request.url).searchParams.get('confirmSignOut')
	return Promise.all([
		epoch.serialize(crypto.randomUUID(), {
			maxAge: deviceSignOutWindowSeconds,
		}),
		// Another tab may still have its own confirmation in flight.
		...browsers
			.filter((item) => !item.reservation || item.reservation === confirmed)
			.map(({ slot }) =>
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
