import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	accountDeviceCodeTtlSeconds,
	deviceBrowserLifetimeSeconds,
	deviceSignOutKey,
	issueAccountDeviceBrowser,
	readAccountDeviceBrowsers,
	readAccountDeviceCodeHash,
	readAccountDeviceEpoch,
	rememberDeviceSignOutGroup,
	serializeDeviceCookie,
} from '#app/account-device-cookie.ts'
import { isSecureRequest, setAuthSessionSecret } from '#app/auth-session.ts'
import {
	deviceSignInSource,
	replaceBrowserSession,
	retryInterruptedAccountChange,
} from '#app/auth-session-revocation.ts'
import { readLiveAuthSession } from '#app/request-auth-cache.ts'
import { buildAccountDeviceSignInApprovedEmail } from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import {
	buildQrCodePath,
	mayCompleteDeviceSignIn,
} from '#app/package-app-device-sign-in.ts'
import { describeRequestingBrowser } from '#app/package-app-device-request.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { getSystemEmailDomain } from '#worker/email/platform-address.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
import {
	devicePollIntervalSeconds,
	formatUserCode,
	generateDeviceCode,
	generateUserCode,
	hashDeviceCode,
} from '#worker/oauth-device/device-grant.ts'
import {
	findDeviceAuthorizationByDeviceCodeHash,
	insertDeviceAuthorization,
	isAccountDeviceBrowserRetired,
	linkAccountDeviceReservations,
	nowSeconds,
	prepareAccountDeviceCancellation,
	purgeExpiredDeviceAuthorizations,
	retiredAccountDeviceBrowsers,
	updateAccountDeviceRequestJson,
	type DeviceAuthorizationRow,
} from '#worker/oauth-device/store.ts'
import { checkRateLimit, type RateLimitConfig } from '#worker/rate-limit.ts'
import { accountDeviceSignInPath, oauthPaths } from '#universal/oauth-paths.ts'
import {
	normalizeRedirectTo,
	resolvePostAuthLandingPath,
} from '#universal/safe-redirect.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

/**
 * "Sign in on another device" for Kody's own full-account sign-in (ADR 0094).
 * A browser that cannot finish `/login` (an e-reader, JavaScript off) asks
 * for a short code; the person approves it on `/device` from a browser that
 * is already signed in, after an explicit full-account confirmation; the
 * asking browser then gets an ordinary Kody session on its next check.
 *
 * Phishing is the risk: anyone who gets a signed-in person to approve a code
 * gets their whole account. So the code lives five minutes, the approval
 * screen shows the asking browser, its approximate location and the time it
 * asked, approving needs a separate confirmation, starts, checks and
 * approvals are rate limited, and every approval emails the account.
 */

/** `client_id` stored on account rows; it is never an OAuth client. */
const accountDeviceClientId = 'kody-account'

/** Seconds between the asking browser's automatic checks. */
const accountDeviceRefreshSeconds = devicePollIntervalSeconds

/** Seconds between checks once a network has checked too often. */
const accountDeviceSlowRefreshSeconds = 30

/** Full-account sign-in requests per IP. */
export const accountDeviceStartRateLimit: RateLimitConfig = {
	maxRequests: 5,
	windowSeconds: 15 * 60,
}

/**
 * Checks from the asking browser per IP: a code checked every five seconds
 * for its whole life is 60, so this leaves room for two at once.
 */
export const accountDevicePollRateLimit: RateLimitConfig = {
	maxRequests: 150,
	windowSeconds: accountDeviceCodeTtlSeconds,
}

/** Full-account approvals per approving person. */
export const accountDeviceApproveRateLimit: RateLimitConfig = {
	maxRequests: 5,
	windowSeconds: 60 * 60,
}

export type AccountDeviceLocation = {
	city: string | null
	region: string | null
	country: string | null
}

export type AccountDeviceRequest = {
	v: 1
	openingSource?: string
	afterSignOutAttempt?: number
	/** Plain label for the browser that asked, e.g. "Chrome 80 on Linux". */
	requester: string
	/** Cloudflare's IP geolocation for the asking browser. */
	location: AccountDeviceLocation | null
	redirectTo: string | null
	rememberMe: boolean
}

function cleanLocationPart(value: unknown) {
	if (typeof value !== 'string') return null
	const trimmed = value.trim().slice(0, 80)
	// `XX` / `T1` are Cloudflare's unknown and Tor country codes.
	return trimmed && trimmed !== 'XX' && trimmed !== 'T1' ? trimmed : null
}

/** Approximate location of a request from Cloudflare's `request.cf`. */
function readRequestLocation(request: Request): AccountDeviceLocation | null {
	const cf = (request as Request & { cf?: Record<string, unknown> }).cf
	const location = {
		city: cleanLocationPart(cf?.city),
		region: cleanLocationPart(cf?.region),
		country: cleanLocationPart(cf?.country),
	}
	return location.city || location.region || location.country ? location : null
}

/** "Salt Lake City, Utah, US", or null when nothing is known. */
export function formatDeviceLocation(location: AccountDeviceLocation | null) {
	if (!location) return null
	const parts = [location.city, location.region, location.country].filter(
		(part): part is string => Boolean(part),
	)
	return parts.length > 0 ? [...new Set(parts)].join(', ') : null
}

function parseAccountDeviceRequest(
	row: Pick<DeviceAuthorizationRow, 'request_json'>,
): AccountDeviceRequest | null {
	try {
		const parsed = JSON.parse(
			row.request_json ?? '',
		) as Partial<AccountDeviceRequest>
		if (parsed?.v !== 1) return null
		const location =
			parsed.location && typeof parsed.location === 'object'
				? {
						city: cleanLocationPart(parsed.location.city),
						region: cleanLocationPart(parsed.location.region),
						country: cleanLocationPart(parsed.location.country),
					}
				: null
		return {
			v: 1,
			openingSource:
				typeof parsed.openingSource === 'string'
					? parsed.openingSource
					: undefined,
			afterSignOutAttempt:
				typeof parsed.openingSource === 'string' &&
				typeof parsed.afterSignOutAttempt === 'number' &&
				Number.isSafeInteger(parsed.afterSignOutAttempt) &&
				parsed.afterSignOutAttempt > 0
					? parsed.afterSignOutAttempt
					: undefined,
			requester:
				typeof parsed.requester === 'string'
					? parsed.requester
					: 'An unknown browser',
			location,
			redirectTo: normalizeRedirectTo(
				typeof parsed.redirectTo === 'string' ? parsed.redirectTo : null,
			),
			rememberMe: parsed.rememberMe === true,
		}
	} catch {
		return null
	}
}

async function readDeviceRow(request: Request, env: Env) {
	const hash = await readAccountDeviceCodeHash(request, env)
	if (!hash) return null
	const [row, epoch] = await Promise.all([
		findDeviceAuthorizationByDeviceCodeHash(env.APP_DB, hash),
		readAccountDeviceEpoch(request, env),
	])
	// Only a completed sign-out supersedes earlier groups. If the confirmed
	// POST failed, its reservation must leave the original approval usable.
	if (row?.kind !== 'account') return null
	if (epoch && !epoch.pending && row.account_browser_id !== epoch.id) {
		const markers = await readAccountDeviceBrowsers(request, env)
		if (
			!markers.some(
				(marker) =>
					marker.id === row.account_browser_id &&
					marker.recoveredFrom === epoch.id,
			)
		)
			return null
	}
	return row
}

async function deviceBrowserState(request: Request, env: Env) {
	const [cookies, group] = await Promise.all([
		readAccountDeviceBrowsers(request, env),
		readAccountDeviceEpoch(request, env),
	])
	const markers = cookies.filter((item) => !item.reservation)
	const reservations = cookies.flatMap((item) =>
		item.reservation ? [deviceSignOutKey(item.reservation)] : [],
	)
	const epoch = group?.id
	// An existing code may predate the browser marker. Keep its sign-out link.
	const previous =
		epoch || markers.length
			? null
			: await runOnD1Primary(() => readDeviceRow(request, env))
	const fallback = epoch ?? previous?.account_browser_id ?? previous?.id
	const candidates = markers.filter(
		(item) => !epoch || item.id === epoch || item.recoveredFrom === epoch,
	)
	// A lost sign-out reply can leave both retired and fresh markers in
	// either order. Only active groups can confirm or receive a new code.
	const ids = candidates.map((item) => item.id)
	if (fallback) ids.push(fallback)
	const retired = await runOnD1Primary(() =>
		retiredAccountDeviceBrowsers(env.APP_DB, [...ids, ...reservations]),
	)
	// A lost reply leaves completed sign-out cookies in the browser. Match
	// the set the page already saw, independent of browser cookie order.
	const completed = reservations.filter((key) => retired.has(key))
	const completedSignOuts = completed.length
		? await sha256Base64Url(completed.sort().join(','))
		: undefined
	const active = candidates.filter((item) => !retired.has(item.id))
	const browsers = active.filter(
		(item) =>
			!completedSignOuts || item.completedSignOuts === completedSignOuts,
	)
	const previousMarker = browsers[0] ?? active[0]
	const id =
		previousMarker?.id ?? (fallback && !retired.has(fallback) ? fallback : null)
	const pending = reservations.filter((key) => !retired.has(key))
	function linkSignOuts(browserId: string, issuedAt: number) {
		return linkAccountDeviceReservations(
			env.APP_DB,
			pending,
			browserId,
			issuedAt + deviceBrowserLifetimeSeconds,
		)
	}
	// A reservation alone or a marker that missed a completed sign-out
	// needs a new click on the sign-in page, never an automatic POST.
	const unconfirmed = !browsers.length && (group?.pending || active.length > 0)
	return {
		browsers,
		linkSignOuts,
		needsRecovery: unconfirmed || (!id && ids.length > 0),
		async issueMarker(now: number) {
			const marker = await issueAccountDeviceBrowser(
				request,
				env,
				id ? { id, confirm: previousMarker?.confirm ?? '' } : null,
				now,
				epoch && retired.has(epoch) ? epoch : undefined,
				completedSignOuts,
			)
			const linked = await linkSignOuts(marker.id, now)
			return linked ? marker : null
		},
	}
}

/** Only a new visit to the sign-in page can prepare another click. Keep a
 * pending reservation's ID so a sign-out still in progress can retire it.
 * After a missed success reply, the retired group needs a fresh ID. */
export async function prepareDeviceSignInRecovery(request: Request, env: Env) {
	const { needsRecovery, issueMarker } = await deviceBrowserState(request, env)
	if (!needsRecovery) return
	const marker = await issueMarker(nowSeconds())
	return marker?.cookie
}

async function deviceBrowser(
	request: Request,
	env: Env,
	now: number,
	redirectTo: string | null,
) {
	const state = await deviceBrowserState(request, env)
	const confirm = new URL(request.url).searchParams.get('confirm')
	const ready = state.browsers.filter(
		(browser) =>
			browser.confirm && browser.issuedAt + accountDeviceCodeTtlSeconds > now,
	)
	// Never loop when cookies are disabled, or continue a redirect from
	// before sign-out under a new browser's marker.
	if (confirm !== null && !ready.some((browser) => browser.confirm === confirm))
		return seeOther(devicePagePath('invalid_request'))
	if (state.needsRecovery) return seeOther(startAgainUrl({ redirectTo }))
	if (ready[0]) {
		// Another tab may have reserved sign-out after the page prepared
		// this marker. Link it before the code can be issued.
		const linked = await state.linkSignOuts(ready[0].id, ready[0].issuedAt)
		return linked ? ready[0] : seeOther(startAgainUrl({ redirectTo }))
	}

	const marker = await state.issueMarker(now)
	if (!marker) return seeOther(startAgainUrl({ redirectTo }))
	// Repeat the same form POST without putting the code or destination in
	// the URL. Only the browser that stored this marker can finish the start.
	return new Response(null, {
		status: 307,
		headers: {
			Location: `${accountDeviceSignInPath}?confirm=${marker.confirm}`,
			'Set-Cookie': marker.cookie,
			'Cache-Control': 'no-store',
			'Referrer-Policy': 'no-referrer',
		},
	})
}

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

type AccountDeviceSignInError = 'rate_limited' | 'invalid_request'

function devicePagePath(error?: AccountDeviceSignInError) {
	return error
		? `${accountDeviceSignInPath}?error=${error}`
		: accountDeviceSignInPath
}

/**
 * `POST /login/device`. From `/login` it asks for a full-account sign-in
 * code; from the code screen (`intent=remember`) it saves "Keep this browser
 * signed in" on the request in progress.
 */
export async function startAccountDeviceSignIn(input: {
	request: Request
	env: Env
}): Promise<Response> {
	const { request, env } = input
	const now = nowSeconds()
	if (!isSameOriginPost(request, env)) {
		return new Response('Cross-origin sign-in requests are not allowed.', {
			status: 403,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	setAuthSessionSecret(env.COOKIE_SECRET)
	if ((await readLiveAuthSession(request, env)).parsed)
		return seeOther('/account')
	const contentType = mediaType(request.headers.get('Content-Type'))
	const form =
		contentType === 'application/x-www-form-urlencoded'
			? await request.formData().catch((error: unknown) => {
					reportHandledError('start-account-device-sign-in-form-read', error)
					return null
				})
			: null
	if (!form) return seeOther(devicePagePath('invalid_request'))
	if (form.get('intent') === 'remember') {
		await saveAccountDeviceRememberMe({
			request,
			env,
			rememberMe: form.get('rememberMe') === 'on',
		})
		return seeOther(devicePagePath())
	}
	const redirectToValue = form.get('redirectTo')
	const redirectTo = normalizeRedirectTo(
		typeof redirectToValue === 'string' ? redirectToValue : null,
	)
	const browser = await deviceBrowser(request, env, now, redirectTo)
	if (browser instanceof Response) return browser
	const ip = getRequestIp(request) ?? 'unknown'
	const limit = await checkRateLimit(
		env.APP_DB,
		`oauth-device:account-start:ip:${ip}`,
		accountDeviceStartRateLimit,
	)
	if (!limit.allowed) return seeOther(devicePagePath('rate_limited'))

	await purgeExpiredDeviceAuthorizations(env.APP_DB, now)
	const deviceCode = generateDeviceCode()
	const deviceCodeHash = await hashDeviceCode(deviceCode)
	const details: AccountDeviceRequest = {
		v: 1,
		...(await deviceSignInSource(request, env)),
		requester: describeRequestingBrowser(request.headers.get('User-Agent')),
		location: readRequestLocation(request),
		redirectTo,
		rememberMe: form.get('rememberMe') === 'on',
	}
	const appOrigin = getAppBaseUrl({ env, requestUrl: request.url })
	let inserted = false
	for (let attempt = 0; attempt < 5 && !inserted; attempt += 1) {
		inserted = await insertDeviceAuthorization(env.APP_DB, {
			id: crypto.randomUUID(),
			device_code_hash: deviceCodeHash,
			user_code: generateUserCode(),
			client_id: accountDeviceClientId,
			scope: '',
			resource: new URL(appOrigin).origin,
			requested_org_slug: null,
			interval_seconds: accountDeviceRefreshSeconds,
			created_at: now,
			expires_at: now + accountDeviceCodeTtlSeconds,
			kind: 'account',
			account_browser_id: browser.id,
			request_json: JSON.stringify(details),
		})
		if (
			!inserted &&
			((await runOnD1Primary(() =>
				isAccountDeviceBrowserRetired(env.APP_DB, browser.id),
			)) ||
				nowSeconds() >= now + accountDeviceCodeTtlSeconds)
		)
			return seeOther(devicePagePath('invalid_request'))
	}
	if (!inserted) {
		return new Response('Could not allocate a sign-in code. Try again.', {
			status: 503,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'auth',
		action: 'account_device_authorization',
		result: 'success',
		ip,
	})
	const secure = isSecureRequest(request)
	return seeOther(devicePagePath(), [
		await serializeDeviceCookie({ env, secure, deviceCode }),
	])
}

async function saveAccountDeviceRememberMe(input: {
	request: Request
	env: Env
	rememberMe: boolean
}) {
	const row = await readDeviceRow(input.request, input.env)
	const details = row ? parseAccountDeviceRequest(row) : null
	if (!row || !details) return false
	return updateAccountDeviceRequestJson(input.env.APP_DB, {
		id: row.id,
		requestJson: JSON.stringify({ ...details, rememberMe: input.rememberMe }),
	})
}

function startAgainUrl(
	details: Pick<AccountDeviceRequest, 'redirectTo'> | null,
) {
	const redirectTo = details?.redirectTo
	return redirectTo
		? `/login?redirectTo=${encodeURIComponent(redirectTo)}`
		: '/login'
}

export type AccountDeviceSignInView =
	| { kind: 'none'; error: AccountDeviceSignInError | null }
	| {
			kind: 'pending'
			userCode: string
			verificationUri: string
			verificationUriComplete: string
			qr: { size: number; path: string }
			/** Whole minutes left, rounded up, computed on the server. */
			minutesLeft: number
			refreshSeconds: number
			/** "Keep this browser signed in", saved on the request. */
			rememberMe: boolean
	  }
	| { kind: 'denied' | 'expired'; startAgainUrl: string }

/** Loader view for the asking browser's `/login/device` page. */
export async function loadAccountDeviceSignInView(input: {
	request: Request
	env: Env
	error: string | null
}): Promise<AccountDeviceSignInView> {
	const row = await readDeviceRow(input.request, input.env)
	const error =
		input.error === 'rate_limited' || input.error === 'invalid_request'
			? input.error
			: null
	if (
		!row ||
		row.status === 'consumed' ||
		(row.status === 'denied' && !row.user_id)
	)
		return { kind: 'none', error }
	const now = nowSeconds()
	if (row.status === 'denied' || row.expires_at <= now) {
		return {
			kind: row.status === 'denied' ? 'denied' : 'expired',
			startAgainUrl: startAgainUrl(parseAccountDeviceRequest(row)),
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
		userCode,
		verificationUri: verificationUri.href,
		verificationUriComplete: verificationUriComplete.href,
		qr: buildQrCodePath(verificationUriComplete.href),
		minutesLeft: Math.max(1, Math.ceil((row.expires_at - now) / 60)),
		refreshSeconds: accountDeviceRefreshSeconds,
		rememberMe: parseAccountDeviceRequest(row)?.rememberMe ?? false,
	}
}

/**
 * Document GET for `/login/device`. An approved request is consumed once and
 * becomes a Kody session cookie on this browser. Returns `{ refreshSeconds }`
 * while the page should keep checking and `{ refreshSeconds: null }` when it
 * should just render.
 */
export async function handleAccountDeviceSignInDocument(input: {
	request: Request
	env: Env
}): Promise<Response | { refreshSeconds: number | null }> {
	const { request, env } = input
	const row = await readDeviceRow(request, env)
	if (!row) return { refreshSeconds: null }
	const secure = isSecureRequest(request)
	setAuthSessionSecret(env.COOKIE_SECRET)
	if ((await readLiveAuthSession(request, env)).parsed) {
		return seeOther('/account', [
			await serializeDeviceCookie({ env, secure, deviceCode: null }),
		])
	}
	const now = nowSeconds()
	if (row.expires_at <= now || row.status === 'denied') {
		return { refreshSeconds: null }
	}
	if (row.status !== 'pending' && row.status !== 'approved') {
		return { refreshSeconds: null }
	}
	const ip = getRequestIp(request) ?? 'unknown'
	const poll = await checkRateLimit(
		env.APP_DB,
		`oauth-device:account-poll:ip:${ip}`,
		accountDevicePollRateLimit,
	)
	if (!poll.allowed) return { refreshSeconds: accountDeviceSlowRefreshSeconds }
	if (row.status === 'pending') {
		return { refreshSeconds: accountDeviceRefreshSeconds }
	}
	if (!mayCompleteDeviceSignIn(request)) return { refreshSeconds: null }
	const fail = (reason: string) => {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'account_device_login',
			result: 'failure',
			ip,
			reason,
		})
		return { refreshSeconds: null }
	}
	const details = parseAccountDeviceRequest(row)
	if (!details || !row.user_id) return fail('invalid_row')
	const user = await createDb(env.APP_DB).findOne(usersTable, {
		where: { stable_user_id: row.user_id },
	})
	if (!user || user.deleted_at) return fail('approver_unavailable')
	const stableUserId = personIdFromStored(user.stable_user_id)
	const sessionCookies = await replaceBrowserSession(
		request,
		env,
		{
			stableUserId,
			email: user.email,
			rememberMe: details.rememberMe,
		},
		{
			device: { id: row.id, afterSignOutAttempt: details.afterSignOutAttempt },
		},
	)
	if (!sessionCookies) {
		if ((await readDeviceRow(request, env))?.status !== 'approved')
			return { refreshSeconds: null }
		// The device can arrive here without ever visiting /login. Keep the
		// approval and check the browser's current account again on redirect.
		const retry = await retryInterruptedAccountChange(request, env, 'device')
		if (retry) return seeOther(devicePagePath(), [retry])
		// A code delivered after its original account was cleared cannot
		// finish. Stop showing it as if approving it again would work.
		await prepareAccountDeviceCancellation(
			env.APP_DB,
			row.device_code_hash,
		).run()
		return fail('account_changed')
	}
	if (details.rememberMe)
		sessionCookies.push(
			await rememberDeviceSignOutGroup(
				request,
				env,
				row.account_browser_id ?? row.id,
			),
		)
	await touchLastActiveAt(env.APP_DB, { stableUserId })
	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'auth',
		action: 'account_device_login',
		result: 'success',
		email: user.email,
		ip,
		path: accountDeviceSignInPath,
	})
	return seeOther(
		resolvePostAuthLandingPath(details.redirectTo) ?? '/account',
		[
			await serializeDeviceCookie({ env, secure, deviceCode: null }),
			...sessionCookies,
		],
	)
}

/** What `/device` shows about a pending full-account sign-in. */
export type AccountDeviceVerificationRequest = {
	userCode: string
	requester: string
	location: string | null
	/** Epoch seconds the asking browser requested the code. */
	requestedAt: number
	/** Whole minutes since the request, computed on the server. */
	requestedMinutesAgo: number
	expiresAt: number
	/** The asking browser's country differs from the approver's. */
	differentCountry: boolean
}

export function describeAccountDeviceRequest(input: {
	row: DeviceAuthorizationRow
	approverRequest: Request
	now?: number
}): AccountDeviceVerificationRequest {
	const details = parseAccountDeviceRequest(input.row)
	const now = input.now ?? nowSeconds()
	const askingCountry = details?.location?.country ?? null
	const approverCountry =
		readRequestLocation(input.approverRequest)?.country ?? null
	return {
		userCode: formatUserCode(input.row.user_code),
		requester: details?.requester ?? 'An unknown browser',
		location: formatDeviceLocation(details?.location ?? null),
		requestedAt: input.row.created_at,
		requestedMinutesAgo: Math.max(
			0,
			Math.floor((now - input.row.created_at) / 60),
		),
		expiresAt: input.row.expires_at,
		differentCountry: Boolean(
			askingCountry && approverCountry && askingCountry !== approverCountry,
		),
	}
}

/**
 * Emails the account after a full-account device sign-in is approved, so a
 * person tricked into approving someone else's code finds out right away.
 */
export async function notifyAccountDeviceSignInApproved(input: {
	env: Env
	requestUrl: string
	email: string
	row: DeviceAuthorizationRow
	approvedAt?: Date
}) {
	const config = resolveTransactionalEmailConfig({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	if (!config) {
		console.warn('account-device-sign-in-notice-skipped', 'no email config')
		return
	}
	const details = parseAccountDeviceRequest(input.row)
	const systemDomain = getSystemEmailDomain(input.env)
	const email = buildAccountDeviceSignInApprovedEmail({
		appBaseUrl: config.appBaseUrl,
		email: input.email,
		approvedAt: input.approvedAt ?? new Date(),
		requester: details?.requester ?? 'An unknown browser',
		location: formatDeviceLocation(details?.location ?? null),
		accountUrl: new URL('/account', config.appBaseUrl).toString(),
		resetPasswordUrl: new URL('/reset-password', config.appBaseUrl).toString(),
		supportEmail: systemDomain ? `support@${systemDomain}` : undefined,
	})
	try {
		const result = await sendGatedTransactionalEmail({
			db: input.env.APP_DB,
			notificationEnv: input.env,
			config: {
				accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
				apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
				apiToken: input.env.CLOUDFLARE_API_TOKEN,
			},
			category: 'essential',
			kind: 'account_device_sign_in',
			message: {
				to: input.email,
				from: config.fromEmail,
				subject: email.subject,
				html: email.html,
				text: email.text,
			},
		})
		// `skipped` means no email API is configured here (local dev, tests).
		if (!result.ok && !result.skipped) {
			console.warn(
				'account-device-sign-in-notice-failed',
				result.error ?? 'send skipped',
			)
		}
	} catch (error) {
		console.warn('account-device-sign-in-notice-error', error)
	}
}
