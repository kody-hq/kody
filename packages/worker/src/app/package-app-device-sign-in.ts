import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { createCookie } from 'remix/cookie'
import { create as createQrCode } from 'qrcode/lib/core/qrcode.js'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	getAuthSessionExpiresAtMs,
	isSecureRequest,
} from '#app/auth-session.ts'
import {
	formatPackageAppOauthClientId,
	parsePackageAppOauthClientId,
} from '#app/package-app-oauth-client-id.ts'
import { resolvePackageAppOauthClient } from '#app/package-app-oauth-client-resolve.ts'
import { mintPackageAppOauthCode } from '#app/package-app-oauth-codes.ts'
import {
	loadConsentPackageMeta,
	parseAndValidateAuthorizeRequest,
	readAuthorizeQuery,
} from '#app/package-app-oauth-authorize.ts'
import { packageAppOauthAppDomain } from '#app/package-app-oauth-consent-copy.ts'
import { parsePackageAppOauthScopes } from '#app/package-app-oauth-scopes.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { continueNavigationResponse } from '#app/continue-navigation.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { deviceAuthorizationStartRateLimit } from '#worker/oauth-device/authorization-endpoint.ts'
import {
	deviceCodeTtlSeconds,
	devicePollIntervalSeconds,
	formatUserCode,
	generateDeviceCode,
	generateUserCode,
	hashDeviceCode,
} from '#worker/oauth-device/device-grant.ts'
import {
	consumeApprovedDeviceAuthorization,
	findDeviceAuthorizationByDeviceCodeHash,
	insertDeviceAuthorization,
	nowSeconds,
	purgeExpiredDeviceAuthorizations,
	type DeviceAuthorizationRow,
} from '#worker/oauth-device/store.ts'
import { checkRateLimit } from '#worker/rate-limit.ts'
import { oauthPaths } from '#universal/oauth-paths.ts'
import {
	packageAppDeviceIntentCookieName,
	packageAppDeviceIntentCookieNameInsecure,
	packageAppDeviceSignInCookieName,
	packageAppDeviceSignInCookieNameInsecure,
	packageAppOauthPaths,
} from '#universal/package-app-oauth-paths.ts'
import { parsePackageAppPath } from '#worker/package-runtime/package-app-serve.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import {
	describeRequestingBrowser,
	parsePackageAppDeviceRequest,
	type PackageAppDeviceRequest,
} from '#app/package-app-device-request.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

/**
 * "Sign in on another device" for package-app visitors on limited browsers
 * (ADR 0094). The limited browser starts an RFC 8628 style request from the
 * app's sign-in page, shows the user code and a QR code, and checks back with
 * plain page reloads. The visitor approves on a device where they are signed
 * in to Kody, on the app's normal consent screen. The limited browser then
 * gets an ordinary package-app authorization code for the redirect_uri and
 * PKCE challenge its own app host started, so the session it ends up with is
 * the same one the normal sign-in produces.
 */

const cookieSecretPurpose = 'kody-package-app-device-sign-in:v1'

/** Seconds between the limited browser's automatic checks. */
export const packageAppDeviceRefreshSeconds = devicePollIntervalSeconds

/** Seconds a "sign in on another device" intent survives the app host hop. */
const deviceIntentTtlSeconds = 10 * 60

let cachedCookies: {
	sourceSecret: string
	secure: ReturnType<typeof createCookie>
	insecure: ReturnType<typeof createCookie>
	intentSecure: ReturnType<typeof createCookie>
	intentInsecure: ReturnType<typeof createCookie>
} | null = null

const getCookies = Effect.fn('package-app-device-sign-in.getCookies')(
	function* (env: Env) {
		const secret = env.COOKIE_SECRET?.trim()
		if (!secret) {
			return yield* Effect.fail(
				new Error('Missing COOKIE_SECRET for package app device sign-in.'),
			)
		}
		if (cachedCookies?.sourceSecret === secret) return cachedCookies
		const derived = yield* legacy('sha256.sha256Base64Url', () =>
			sha256Base64Url(`${cookieSecretPurpose}:${secret}`),
		)
		const shared = {
			httpOnly: true,
			sameSite: 'Lax' as const,
			path: '/',
			maxAge: deviceCodeTtlSeconds,
			secrets: [derived],
		}
		cachedCookies = {
			sourceSecret: secret,
			secure: createCookie(packageAppDeviceSignInCookieName, {
				...shared,
				secure: true,
			}),
			insecure: createCookie(packageAppDeviceSignInCookieNameInsecure, shared),
			intentSecure: createCookie(packageAppDeviceIntentCookieName, {
				...shared,
				maxAge: deviceIntentTtlSeconds,
				secure: true,
			}),
			intentInsecure: createCookie(packageAppDeviceIntentCookieNameInsecure, {
				...shared,
				maxAge: deviceIntentTtlSeconds,
			}),
		}
		return cachedCookies
	},
)

const serializeDeviceIntentCookie = Effect.fn(
	'package-app-device-sign-in.serializeDeviceIntentCookie',
)(function* (input: { env: Env; secure: boolean; clientId: string | null }) {
	const cookies = yield* getCookies(input.env)
	const cookie = input.secure ? cookies.intentSecure : cookies.intentInsecure
	return input.clientId
		? yield* outbound(
				'package-app-device-sign-in.serializeDeviceIntentCookie.serialize',
				() =>
					cookie.serialize(input.clientId!.toLowerCase(), {
						secure: input.secure,
						maxAge: deviceIntentTtlSeconds,
					}),
				{ timeout: '30 seconds' },
			).pipe(Effect.mapError(outboundCause))
		: yield* outbound(
				'package-app-device-sign-in.serializeDeviceIntentCookie.serialize',
				() =>
					cookie.serialize('', {
						secure: input.secure,
						maxAge: 0,
						expires: new Date(0),
					}),
				{ timeout: '30 seconds' },
			).pipe(Effect.mapError(outboundCause))
})

/**
 * The package-app client id a limited browser asked to sign in to on another
 * device, when the authorize request that comes back from the app host should
 * start that sign-in instead of showing the password form.
 */
export const readPackageAppDeviceIntent = Effect.fn(
	'package-app-device-sign-in.readPackageAppDeviceIntent',
)(function* (request: Request, env: Env) {
	const header = request.headers.get('Cookie')
	if (!header) return null
	const cookies = yield* getCookies(env)
	for (const cookie of [cookies.intentSecure, cookies.intentInsecure]) {
		const value = yield* outbound(
			'package-app-device-sign-in.readPackageAppDeviceIntent.parse',
			() => cookie.parse(header),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
		if (typeof value === 'string' && value) return value
	}
	return null
})

const serializeDeviceCookie = Effect.fn(
	'package-app-device-sign-in.serializeDeviceCookie',
)(function* (input: { env: Env; secure: boolean; deviceCode: string }) {
	const cookies = yield* getCookies(input.env)
	const cookie = input.secure ? cookies.secure : cookies.insecure
	return yield* outbound(
		'package-app-device-sign-in.serializeDeviceCookie.serialize',
		() =>
			cookie.serialize(input.deviceCode, {
				secure: input.secure,
				maxAge: deviceCodeTtlSeconds,
			}),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

export const destroyPackageAppDeviceCookie = Effect.fn(
	'package-app-device-sign-in.destroyPackageAppDeviceCookie',
)(function* (input: { env: Env; secure: boolean }) {
	const cookies = yield* getCookies(input.env)
	const cookie = input.secure ? cookies.secure : cookies.insecure
	return yield* outbound(
		'package-app-device-sign-in.destroyPackageAppDeviceCookie.serialize',
		() =>
			cookie.serialize('', {
				secure: input.secure,
				maxAge: 0,
				expires: new Date(0),
			}),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

const readDeviceCode = Effect.fn('package-app-device-sign-in.readDeviceCode')(
	function* (request: Request, env: Env) {
		const header = request.headers.get('Cookie')
		if (!header) return null
		const cookies = yield* getCookies(env)
		for (const cookie of [cookies.secure, cookies.insecure]) {
			const value = yield* outbound(
				'package-app-device-sign-in.readDeviceCode.parse',
				() => cookie.parse(header),
				{ timeout: '30 seconds' },
			).pipe(Effect.mapError(outboundCause))
			if (typeof value === 'string' && value.startsWith('kody_dc_'))
				return value
		}
		return null
	},
)

function isSameOriginPost(request: Request, env: Env) {
	const appOrigin = new URL(getAppBaseUrl({ env, requestUrl: request.url }))
		.origin
	const origin = request.headers.get('Origin')
	if (origin) return origin === appOrigin
	return request.headers.get('Sec-Fetch-Site') === 'same-origin'
}

function seeOther(location: string, setCookies: Array<string> = []) {
	const headers = new Headers({
		Location: location,
		'Cache-Control': 'no-store',
		'Referrer-Policy': 'no-referrer',
	})
	for (const cookie of setCookies) headers.append('Set-Cookie', cookie)
	return new Response(null, { status: 303, headers })
}

function devicePagePath(error?: 'rate_limited' | 'invalid_request') {
	return error
		? `${packageAppOauthPaths.device}?error=${error}`
		: packageAppOauthPaths.device
}

/**
 * `POST /oauth/package-app/device` from the app's sign-in page. `authorize`
 * is the package-app authorize path the sign-in page was resuming; it is
 * validated exactly like a normal authorize request before anything is
 * stored.
 */
export const startPackageAppDeviceSignIn = Effect.fn(
	'package-app-device-sign-in.startPackageAppDeviceSignIn',
)(function* (input: {
	request: Request
	env: Env
}): Effect.fn.Return<Response, unknown> {
	const { request, env } = input
	if (!isSameOriginPost(request, env)) {
		return new Response('Cross-origin sign-in requests are not allowed.', {
			status: 403,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	const contentType = mediaType(request.headers.get('Content-Type'))
	const form =
		contentType === 'application/x-www-form-urlencoded'
			? yield* outbound(
					'package-app-device-sign-in.startPackageAppDeviceSignIn.formData',
					() => request.formData(),
					{ timeout: '30 seconds' },
				)
					.pipe(Effect.mapError(outboundCause))
					.pipe(Effect.catch(() => Effect.succeed(null)))
			: null
	const target = normalizeRedirectTo(
		typeof form?.get('authorize') === 'string'
			? String(form?.get('authorize'))
			: null,
	)
	const appOrigin = getAppBaseUrl({ env, requestUrl: request.url })
	const targetUrl = target ? new URL(target, appOrigin) : null
	if (targetUrl?.pathname === packageAppOauthPaths.authorize) {
		const validated = yield* parseAndValidateAuthorizeRequest({
			env,
			query: readAuthorizeQuery(targetUrl),
			requestUrl: request.url,
			request,
		})
		if (!validated.ok) return validated.response
		return yield* createPackageAppDeviceSignIn({ request, env, validated })
	}
	const packagePath = targetUrl ? parsePackageAppPath(targetUrl.pathname) : null
	if (!targetUrl || !packagePath) {
		return seeOther(devicePagePath('invalid_request'))
	}
	// A Kody package path (the app's Open link) has no PKCE request yet. Send
	// the browser through the app's own sign-in start, remembering that it
	// asked for another device; the authorize request it comes back with
	// starts the device sign-in (see `handlePackageAppOauthAuthorizeRequest`).
	const { resolvePackageAppSignInStartUrl } = yield* outbound(
		'package-app-device-sign-in.startPackageAppDeviceSignIn.import',
		() => import('#app/package-app-origin.ts'),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
	const signInStart = yield* resolvePackageAppSignInStartUrl({
		env,
		requestUrl: targetUrl,
		packagePath,
	})
	const signInStartLocation =
		signInStart.origin === new URL(appOrigin).origin
			? `${signInStart.pathname}${signInStart.search}`
			: signInStart.toString()
	// `form-action 'self'` blocks a redirect from this form POST to the app
	// host, so the browser continues there from a page.
	return continueNavigationResponse({
		location: signInStartLocation,
		setCookies: [
			yield* serializeDeviceIntentCookie({
				env,
				secure: isSecureRequest(request),
				clientId: formatPackageAppOauthClientId({
					username: packagePath.username,
					kodyId: packagePath.kodyId,
				}),
			}),
		],
	})
})

type ValidatedAuthorizeRequest = Extract<
	Effect.Success<ReturnType<typeof parseAndValidateAuthorizeRequest>>,
	{ ok: true }
>

/**
 * Store a pending package-app device sign-in for a validated authorize
 * request and send the limited browser to its code page. Shared by the
 * sign-in page's POST and the authorize request that resumes a package-path
 * start.
 */
export const createPackageAppDeviceSignIn = Effect.fn(
	'package-app-device-sign-in.createPackageAppDeviceSignIn',
)(function* (input: {
	request: Request
	env: Env
	validated: ValidatedAuthorizeRequest
	clearIntent?: boolean
}): Effect.fn.Return<Response, unknown> {
	const { request, env, validated } = input
	const ip = getRequestIp(request) ?? 'unknown'
	const limit = yield* legacy('rate-limit.checkRateLimit', () =>
		checkRateLimit(
			env.APP_DB,
			`oauth-device:start:ip:${ip}`,
			deviceAuthorizationStartRateLimit,
		),
	)
	if (!limit.allowed) return seeOther(devicePagePath('rate_limited'))

	const now = nowSeconds()
	yield* legacy('store.purgeExpiredDeviceAuthorizations', () =>
		purgeExpiredDeviceAuthorizations(env.APP_DB, now),
	)
	const deviceCode = generateDeviceCode()
	const deviceCodeHash = yield* legacy('device-grant.hashDeviceCode', () =>
		hashDeviceCode(deviceCode),
	)
	const requestJson: PackageAppDeviceRequest = {
		v: 1,
		state: validated.state,
		codeChallenge: validated.codeChallenge,
		requester: describeRequestingBrowser(request.headers.get('User-Agent')),
		rememberMe: true,
	}
	let inserted = false
	for (let attempt = 0; attempt < 5 && !inserted; attempt += 1) {
		inserted = yield* legacy('store.insertDeviceAuthorization', () =>
			insertDeviceAuthorization(env.APP_DB, {
				id: crypto.randomUUID(),
				device_code_hash: deviceCodeHash,
				user_code: generateUserCode(),
				client_id: validated.client.clientId,
				scope: validated.scopes.join(' '),
				resource: validated.redirectUri,
				requested_org_slug: null,
				interval_seconds: devicePollIntervalSeconds,
				created_at: now,
				expires_at: now + deviceCodeTtlSeconds,
				kind: 'package_app',
				request_json: JSON.stringify(requestJson),
			}),
		)
	}
	if (!inserted) {
		return new Response('Could not allocate a sign-in code. Try again.', {
			status: 503,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	void logAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'oauth',
		action: 'device_authorization',
		result: 'success',
		ip,
		clientId: validated.client.clientId,
	})
	const secure = isSecureRequest(request)
	return seeOther(devicePagePath(), [
		yield* serializeDeviceCookie({ env, secure, deviceCode }),
		...(input.clearIntent
			? [yield* serializeDeviceIntentCookie({ env, secure, clientId: null })]
			: []),
	])
})

const readDeviceRow = Effect.fn('package-app-device-sign-in.readDeviceRow')(
	function* (request: Request, env: Env) {
		const deviceCode = yield* readDeviceCode(request, env)
		if (!deviceCode) return null
		const hash = yield* legacy('device-grant.hashDeviceCode', () =>
			hashDeviceCode(deviceCode),
		)
		const row = yield* legacy(
			'store.findDeviceAuthorizationByDeviceCodeHash',
			() => findDeviceAuthorizationByDeviceCodeHash(env.APP_DB, hash),
		)
		return row?.kind === 'package_app' ? row : null
	},
)

/** Where "Start again" sends the visitor: the app's own sign-in start. */
function appSignInStartUrl(row: DeviceAuthorizationRow) {
	const client = parsePackageAppOauthClientId(row.client_id)
	return Result.match(
		Result.try(() => {
			const url = new URL(packageAppOauthPaths.login, row.resource)
			if (client) {
				url.searchParams.set('app', client.kodyId)
				url.searchParams.set('org', client.username)
			}
			return url.toString()
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return '/'
			},
		},
	)
}

/** QR code as one SVG path in module units, quiet zone included. */
export function buildQrCodePath(text: string) {
	const { modules } = createQrCode(text, { errorCorrectionLevel: 'M' })
	const quiet = 2
	let path = ''
	for (let row = 0; row < modules.size; row += 1) {
		for (let column = 0; column < modules.size; column += 1) {
			if (modules.data[row * modules.size + column]) {
				path += `M${column + quiet} ${row + quiet}h1v1h-1z`
			}
		}
	}
	return { size: modules.size + quiet * 2, path }
}

export type PackageAppDeviceSignInView =
	| { kind: 'none'; error: 'rate_limited' | 'invalid_request' | null }
	| {
			kind: 'pending'
			appName: string
			appDomain: string | null
			userCode: string
			verificationUri: string
			verificationUriComplete: string
			qr: { size: number; path: string }
			expiresAt: number
			refreshSeconds: number
	  }
	| {
			kind: 'denied' | 'expired'
			appName: string
			startAgainUrl: string
	  }

const appNameFor = Effect.fn('package-app-device-sign-in.appNameFor')(
	function* (env: Env, row: DeviceAuthorizationRow) {
		const client = parsePackageAppOauthClientId(row.client_id)
		if (!client) return 'this app'
		const meta = yield* loadConsentPackageMeta({
			env,
			orgUsername: client.username,
			kodyId: client.kodyId,
		})
		return meta.packageName
	},
)

/** Loader view for the limited browser's device sign-in page. */
export const loadPackageAppDeviceSignInView = Effect.fn(
	'package-app-device-sign-in.loadPackageAppDeviceSignInView',
)(function* (input: {
	request: Request
	env: Env
	error: string | null
}): Effect.fn.Return<PackageAppDeviceSignInView, unknown> {
	const row = yield* readDeviceRow(input.request, input.env)
	const error =
		input.error === 'rate_limited' || input.error === 'invalid_request'
			? input.error
			: null
	if (!row || row.status === 'consumed') return { kind: 'none', error }
	const appName = yield* appNameFor(input.env, row)
	const expired = row.expires_at <= nowSeconds()
	if (row.status === 'denied' || expired) {
		return {
			kind: row.status === 'denied' ? 'denied' : 'expired',
			appName,
			startAgainUrl: appSignInStartUrl(row),
		}
	}
	const appOrigin = getAppBaseUrl({
		env: input.env,
		requestUrl: input.request.url,
	})
	const userCode = formatUserCode(row.user_code)
	const verificationUri = new URL(oauthPaths.device, appOrigin)
	const verificationUriComplete = new URL(verificationUri)
	verificationUriComplete.searchParams.set('user_code', userCode)
	return {
		kind: 'pending',
		appName,
		appDomain: packageAppOauthAppDomain(row.resource),
		userCode,
		verificationUri: verificationUri.href,
		verificationUriComplete: verificationUriComplete.href,
		qr: buildQrCodePath(verificationUriComplete.href),
		expiresAt: row.expires_at,
		refreshSeconds: packageAppDeviceRefreshSeconds,
	}
})

/**
 * Document GET for the device sign-in page. An approved request is consumed
 * once and turned into a package-app authorization code for the redirect_uri
 * and PKCE challenge the app host started; the limited browser is sent there
 * like a normal consent. Returns `{ pending: true }` while the page should
 * keep checking and `{ pending: false }` when it should just render.
 */
export const handlePackageAppDeviceSignInDocument = Effect.fn(
	'package-app-device-sign-in.handlePackageAppDeviceSignInDocument',
)(function* (input: {
	request: Request
	env: Env
}): Effect.fn.Return<Response | { pending: boolean }, unknown> {
	const { request, env } = input
	const row = yield* readDeviceRow(request, env)
	if (!row) return { pending: false }
	const now = nowSeconds()
	if (row.status === 'pending' && row.expires_at > now) {
		return { pending: true }
	}
	if (row.status !== 'approved') return { pending: false }
	const secure = isSecureRequest(request)
	if (
		!(yield* legacy('store.consumeApprovedDeviceAuthorization', () =>
			consumeApprovedDeviceAuthorization(env.APP_DB, row.id, now),
		))
	) {
		return { pending: false }
	}
	const ip = getRequestIp(request) ?? undefined
	const fail = (reason: string) => {
		void logAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'oauth',
			action: 'device_token',
			result: 'failure',
			ip,
			clientId: row.client_id,
			reason,
		})
		return { pending: false }
	}
	const details = parsePackageAppDeviceRequest(row)
	const parsedClient = parsePackageAppOauthClientId(row.client_id)
	if (!details || !parsedClient || !row.user_id) return fail('invalid_row')
	const resolved = yield* resolvePackageAppOauthClient({
		env,
		username: parsedClient.username,
		kodyId: parsedClient.kodyId,
	})
	if (!resolved) return fail('app_unavailable')
	const user = yield* outbound(
		'package-app-device-sign-in.handlePackageAppDeviceSignInDocument.findOne',
		() =>
			createDb(env.APP_DB).findOne(usersTable, {
				where: { stable_user_id: row.user_id },
			}),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
	if (!user || user.deleted_at || typeof user.username !== 'string') {
		return fail('approver_unavailable')
	}
	const { scopes } = parsePackageAppOauthScopes(row.approved_scope)
	const minted = yield* mintPackageAppOauthCode({
		env,
		record: {
			personId: row.user_id,
			username: user.username,
			orgUsername: resolved.client.username,
			kodyId: resolved.client.kodyId,
			redirectUri: row.resource,
			codeChallenge: details.codeChallenge,
			scopes,
			sessionExpiresAt: getAuthSessionExpiresAtMs({
				rememberMe: details.rememberMe,
				issuedAt: yield* Clock.currentTimeMillis,
			}),
		},
	})
	if (!minted) return fail('code_storage_unavailable')
	void logAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'oauth',
		action: 'device_token',
		result: 'success',
		email: user.email,
		ip,
		clientId: row.client_id,
	})
	const target = new URL(row.resource)
	target.searchParams.set('code', minted.code)
	if (details.state) target.searchParams.set('state', details.state)
	return seeOther(target.toString(), [
		yield* destroyPackageAppDeviceCookie({ env, secure }),
	])
})
