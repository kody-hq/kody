import { useServerFn } from '@tanstack/react-start'
import { isBrowserFetchNetworkError } from '#client/browser-fetch-network-error.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import {
	beginSubmission,
	forgetSubmission,
	type SubmissionScope,
} from '../platform-submissions.ts'
import {
	readConnectIntegration,
	readConnectChooser,
} from '#start/server/connect-integration'
import {
	connectOAuth,
	exchangeOAuthToken,
	pollDeviceConnect,
	saveOAuthApp,
	startDeviceConnect,
} from '#start/server/account-mutations'
import {
	normalizeProviderKey,
	safeParseHost,
} from '@kody-internal/shared/url-hosts.ts'
import {
	pickAuthorizeScopeHost,
	resolveAuthorizeRequestScopes,
} from '#universal/oauth-authorize-scopes.ts'
import type { ConnectOauthLoaderData } from '#universal/loader-data.ts'
import {
	isConnectOauthCallbackUrl,
	type OAuthCallback,
} from '#universal/oauth-connect.ts'
import { readOrgSlugFromUrl } from '#universal/org-binding/url.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import {
	cardCss,
	insetCardCss,
	pageEyebrowCss,
	pageHeaderCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { accountDisclosureCss } from './account-management-components.tsx'
import {
	type ConnectOauthConfig,
	type ConnectOauthQueryConfig,
	connectOauthScopeError,
	createCodeChallenge,
	createCodeVerifier,
	isSafeExternalUrl,
	normalizeHosts,
	parseAllowedHosts,
	parseExtraParams,
	parseOptionalBoolean,
	parseOptionalUrl,
	parseProviderSetupInstructions,
	parseScopes,
	parseSessionConnectOauthConfig,
	parseTokenExchangeStyle,
} from '#client/routes/connect-oauth-config.ts'

export type ConnectOauthStatusTone = 'info' | 'warn' | 'error'
export type { ConnectOauthStep } from '#client/routes/connect-oauth-state.ts'

export type ConnectOauthDeviceStartResult =
	| {
			ok: true
			sessionId: string
			userCode: string
			verificationUri: string
			verificationUriComplete: string | null
			expiresIn: number
			interval: number
	  }
	| { ok: false; error: string }

export type ConnectOauthDevicePollResult =
	| {
			ok: true
			status: 'authorization_pending' | 'slow_down'
			interval: number
			expiresIn: number
	  }
	| {
			ok: true
			status: 'approved'
			accessTokenSaved: boolean
			refreshTokenSaved: boolean
			hostApprovalLinks: unknown
			nextSteps: unknown
	  }
	| {
			ok: false
			status:
				| 'access_denied'
				| 'expired_token'
				| 'invalid_session'
				| 'rate_limited'
				| 'provider_error'
				| 'persist_failed'
				| 'unknown'
			error: string
	  }

type OAuthExchangeResult =
	| { ok: true; data: Record<string, unknown>; status: number }
	| {
			ok: true
			saved: ReturnType<typeof readSavedConnection>
			attemptId?: string
	  }
	| { ok: false; status: number; error: string }

type SaveOauthAppResult =
	| {
			ok: true
			clientId: string
			appSlug: string
			extraAuthorizeParams: Record<string, string>
	  }
	| { ok: false; error: string }

export function connectOauthErrorStatus(
	callback: Extract<OAuthCallback, { kind: 'error' }>,
): { statusTone: ConnectOauthStatusTone; statusMessage: string } {
	const description = callback.description?.trim()
	if (
		callback.error === 'user_denied' ||
		(callback.error === 'access_denied' &&
			(!description || /^the user denied the request\.?$/i.test(description)))
	) {
		return {
			statusTone: 'warn',
			statusMessage:
				'Access wasn’t granted. You can close this tab or try connecting again.',
		}
	}
	return {
		statusTone: 'error',
		statusMessage: description || `OAuth error: ${callback.error}`,
	}
}

// These operations run imperatively during setup and callback completion.
// Start owns redirects before the page's normal error handling sees failures.
export function useConnectOauthOperations() {
	return {
		readIntegration: useServerFn(readConnectIntegration),
		readChooser: useServerFn(readConnectChooser),
		saveApp: useServerFn(saveConnectOauthApp),
		exchangeCode: useServerFn(exchangeConnectOauthCode),
		saveConnection: useServerFn(saveConnectOauthConnection),
	}
}

export type ConnectOauthQueryConfigResult =
	| { ok: true; value: ConnectOauthQueryConfig }
	| { ok: false; error: string }

export type ConnectOauthChooserOption = NonNullable<
	ConnectOauthLoaderData['chooser']
>['options'][number]

const connectOauthConfigStorageKey = 'connect-oauth:config'
const connectOauthOrgStorageKey = 'connect-oauth:org'

const reservedAuthorizeParams = new Set([
	'client_id',
	'code_challenge',
	'code_challenge_method',
	'redirect_uri',
	'response_type',
	'scope',
	'state',
])

/**
 * Destination org for `/connect/oauth`. The redirect URI stays org-less; the
 * creation handoff mirrors `org` in sessionStorage only for the in-flight
 * provider round-trip. Fresh visits use the URL alone (or the signup org).
 */
const connectOauthReplaceLiveStorageKey = 'connect-oauth:replace-live'

/**
 * Remember that the user explicitly chose "Replace this app" for a
 * connection name, so the post-OAuth save (after the provider redirect)
 * carries the confirmation the server requires.
 */
export function persistConnectOauthReplaceLive(providerKey: string | null) {
	if (typeof window === 'undefined') return
	try {
		if (!providerKey) {
			sessionStorage.removeItem(connectOauthReplaceLiveStorageKey)
			return
		}
		sessionStorage.setItem(connectOauthReplaceLiveStorageKey, providerKey)
	} catch {
		// Best-effort; the server refuses the replace and the page says why.
	}
}

function readConnectOauthReplaceLive(providerKey: string) {
	if (typeof window === 'undefined') return false
	try {
		return (
			sessionStorage.getItem(connectOauthReplaceLiveStorageKey) === providerKey
		)
	} catch {
		return false
	}
}

export function persistConnectOauthOrgSlug(orgSlug: string | null) {
	if (typeof window === 'undefined') return
	try {
		if (!orgSlug) {
			sessionStorage.removeItem(connectOauthOrgStorageKey)
			return
		}
		sessionStorage.setItem(connectOauthOrgStorageKey, orgSlug)
	} catch {
		// Org caching is best-effort; fetches without it stay on the signup org.
	}
}

function readStoredConnectOauthOrgSlug(): string | null {
	if (typeof window === 'undefined') return null
	try {
		const raw = sessionStorage.getItem(connectOauthOrgStorageKey)?.trim()
		return raw || null
	} catch {
		return null
	}
}

/**
 * Explicit `?org=` wins. Storage is only consulted on the provider callback
 * (registered redirect URI has no org), so a later org-less visit cannot
 * inherit a previous team handoff.
 */
export function readConnectOauthOrgSlug(url: URL): string | null {
	const fromUrl = readOrgSlugFromUrl(url)
	if (fromUrl) return fromUrl
	if (isConnectOauthCallbackUrl(url)) {
		return readStoredConnectOauthOrgSlug()
	}
	return null
}

/** Drop code/error from the URL while keeping the handoff `org` for account binds. */
export function connectOauthCallbackHref(
	ssrRedirectUri: string | null,
	orgSlug: string | null,
) {
	const clean = new URL(
		getConnectOauthRedirectUri(ssrRedirectUri),
		window.location.origin,
	)
	if (orgSlug) clean.searchParams.set('org', orgSlug)
	return `${clean.pathname}${clean.search}`
}

async function saveConnectOauthConnection(input: {
	config: ConnectOauthConfig
	callbackUrl: string
	tokenPayload: Record<string, unknown>
	orgSlug: string | null
	onSaveSettled?: () => void
}): Promise<
	| {
			ok: true
			accessTokenSaved: boolean
			refreshTokenSaved: boolean
			nextSteps: unknown
			scopeGrant: ConnectOauthScopeGrantView | null
			reviewPreviousGrant?: true
	  }
	| { ok: false; error: string }
> {
	const { config, orgSlug } = input
	const payload = (await connectOAuth({
		data: {
			orgSlug: orgSlug ?? undefined,
			fields: {
				provider: config.provider,
				appSlug: config.appSlug,
				...(config.platformAppSlug
					? { platformAppSlug: config.platformAppSlug }
					: {}),
				authorizeUrl: config.authorizeUrl,
				...(config.deviceAuthorizationUrl
					? { deviceAuthorizationUrl: config.deviceAuthorizationUrl }
					: {}),
				tokenUrl: config.tokenUrl,
				apiBaseUrl: config.apiBaseUrl,
				scopes: config.scopes,
				scopeSeparator: config.scopeSeparator,
				extraAuthorizeParams: config.extraAuthorizeParams,
				flow: config.flow,
				usePkce: config.usePkce,
				tokenExchangeStyle: config.tokenExchangeStyle,
				clientId: config.clientId,
				allowedHosts: config.allowedHosts,
				tokenPayload: input.tokenPayload,
				...(config.pinnedAppSlug
					? { pinnedAppSlug: config.pinnedAppSlug }
					: {}),
				...(readConnectOauthReplaceLive(config.providerKey)
					? { replaceLiveConnection: true }
					: {}),
			},
		},
	}).finally(input.onSaveSettled)) as Record<string, unknown>

	return readSavedConnection(payload)
}

function readSavedConnection(payload: Record<string, unknown>) {
	return {
		ok: true as const,
		accessTokenSaved: payload.accessTokenSaved === true,
		refreshTokenSaved: payload.refreshTokenSaved === true,
		nextSteps: payload.nextSteps,
		scopeGrant: parseScopeGrant(payload.scopeGrant),
		...(payload.reviewPreviousGrant === true
			? { reviewPreviousGrant: true as const }
			: {}),
	}
}

type ConnectOauthScopeGrantView = {
	granted: Array<string> | null
	missing: Array<string>
	extra: Array<string>
}

function readStringList(value: unknown): Array<string> {
	return Array.isArray(value)
		? value.filter((entry): entry is string => typeof entry === 'string')
		: []
}

function parseScopeGrant(value: unknown): ConnectOauthScopeGrantView | null {
	if (!value || typeof value !== 'object') return null
	const record = value as Record<string, unknown>
	return {
		granted: Array.isArray(record.granted)
			? readStringList(record.granted)
			: null,
		missing: readStringList(record.missing),
		extra: readStringList(record.extra),
	}
}

/** Keep the page's org on chooser links from org-less integrations.json. */
export function withConnectOauthChooserOrg(
	options: ReadonlyArray<ConnectOauthChooserOption>,
	orgSlug: string | null,
): Array<ConnectOauthChooserOption> {
	if (!orgSlug) return [...options]
	return options.map((option) => {
		const url = new URL(option.href, 'https://kody.local')
		url.searchParams.set('org', orgSlug)
		return { ...option, href: `${url.pathname}${url.search}` }
	})
}

export function connectOauthDataWithChooserOrg(
	data: ConnectOauthLoaderData,
	orgSlug: string | null,
): ConnectOauthLoaderData {
	if (!data.chooser) return data
	return {
		...data,
		chooser: {
			...data.chooser,
			options: withConnectOauthChooserOrg(data.chooser.options, orgSlug),
		},
	}
}

export function readConnectOauthQueryConfig(
	url: URL,
	pinnedProvider: string | null = null,
): ConnectOauthQueryConfigResult {
	const params = pinnedProvider
		? new URLSearchParams({ provider: pinnedProvider })
		: url.searchParams
	const scopesParam = url.searchParams.get('scopes')
	if (pinnedProvider && scopesParam !== null) params.set('scopes', scopesParam)
	const readRequired = (key: string) => {
		const value = params.get(key)
		return value && value.trim() ? value.trim() : null
	}
	const readOptional = (key: string) => {
		const value = params.get(key)
		return value && value.trim() ? value.trim() : null
	}
	const provider = readRequired('provider')
	const authorizeUrl = readOptional('authorizeUrl')
	const deviceAuthorizationUrlRaw = readOptional('deviceAuthorizationUrl')
	const tokenUrl = readOptional('tokenUrl')
	const apiBaseUrl = parseOptionalUrl(readOptional('apiBaseUrl'))
	if (!provider) {
		return {
			ok: false,
			error: 'Missing required OAuth configuration parameters.',
		}
	}
	const authorizeHost = authorizeUrl ? safeParseHost(authorizeUrl) : null
	if (authorizeUrl && (!isSafeExternalUrl(authorizeUrl) || !authorizeHost)) {
		return { ok: false, error: 'Authorize URL must be valid.' }
	}
	let deviceAuthorizationUrl: string | null = null
	if (deviceAuthorizationUrlRaw) {
		if (!isSafeExternalUrl(deviceAuthorizationUrlRaw)) {
			return { ok: false, error: 'Device authorization URL must be valid.' }
		}
		deviceAuthorizationUrl = deviceAuthorizationUrlRaw
	}
	const tokenHost = tokenUrl ? safeParseHost(tokenUrl) : null
	if (tokenUrl && !tokenHost) {
		return { ok: false, error: 'Token URL must be valid when provided.' }
	}
	const rawFlow = readOptional('flow')?.toLowerCase() ?? null
	const flow =
		rawFlow === 'pkce' || rawFlow === 'confidential' || rawFlow === 'device'
			? rawFlow
			: null
	const usePkce = parseOptionalBoolean(readOptional('pkce'))
	const tokenExchangeStyle = parseTokenExchangeStyle(
		readOptional('tokenExchangeStyle'),
	)
	const rawScopes = readOptional('scopes')
	const scopes = rawScopes == null ? null : parseScopes(rawScopes)
	const scopeSeparator = readOptional('scopeSeparator')
	const rawExtraAuthorizeParams = readOptional('extraAuthorizeParams')
	const extraAuthorizeParams =
		rawExtraAuthorizeParams == null
			? null
			: parseExtraParams(rawExtraAuthorizeParams)
	const dashboardUrl = parseOptionalUrl(readOptional('dashboardUrl'))
	const loginHint = readOptional('loginHint')
	const providerKey = normalizeProviderKey(provider)
	if (!providerKey) {
		return { ok: false, error: 'Provider must contain letters or numbers.' }
	}
	const providerSetupInstructions = parseProviderSetupInstructions(
		readOptional('providerSetupInstructions'),
	)
	const deviceHost = deviceAuthorizationUrl
		? safeParseHost(deviceAuthorizationUrl)
		: null
	const allowedHosts = normalizeHosts([
		...(tokenHost ? [tokenHost] : []),
		...(deviceHost ? [deviceHost] : []),
		...parseAllowedHosts(readOptional('allowedHosts')),
	])
	return {
		ok: true,
		value: {
			provider,
			providerKey,
			authorizeHost:
				authorizeHost ||
				(deviceAuthorizationUrl ? safeParseHost(deviceAuthorizationUrl) : null),
			authorizeUrl,
			deviceAuthorizationUrl,
			tokenUrl,
			apiBaseUrl,
			scopes,
			flow,
			usePkce,
			tokenExchangeStyle,
			scopeSeparator,
			extraAuthorizeParams,
			providerSetupInstructions,
			dashboardUrl,
			allowedHosts,
			loginHint,
		},
	}
}

export function getConnectOauthRedirectUri(ssrRedirectUri: string | null) {
	if (typeof window === 'undefined') return ssrRedirectUri ?? ''
	return `${window.location.origin}${window.location.pathname}`
}

export function getConnectOauthStateKey(providerKey: string) {
	return `connect-oauth:${providerKey}`
}

function getConnectOauthPkceKey(providerKey: string) {
	return `connect-oauth:${providerKey}:pkce`
}

export function persistConnectOauthConfig(nextConfig: ConnectOauthConfig) {
	try {
		sessionStorage.setItem(
			connectOauthConfigStorageKey,
			JSON.stringify(nextConfig),
		)
	} catch {
		// Config caching is best-effort; the required OAuth state write below still fails visibly.
	}
}

export function readStoredConnectOauthConfig(): ConnectOauthConfig | null {
	if (typeof window === 'undefined') return null
	const raw = sessionStorage.getItem(connectOauthConfigStorageKey)
	if (!raw) return null
	return parseSessionConnectOauthConfig(raw)
}

function createConnectOauthState(key: string) {
	const value = crypto.randomUUID()
	sessionStorage.setItem(key, value)
	return value
}

export function validateConnectOauthState(
	key: string,
	returned: string | null,
) {
	const expected = sessionStorage.getItem(key)
	return Boolean(expected && returned && expected === returned)
}

export async function buildConnectOauthAuthorizeUrl(input: {
	config: ConnectOauthConfig
	hasConfigError: boolean
	redirectUri: string
}) {
	if (input.hasConfigError) {
		throw new Error('Unable to start OAuth with invalid configuration.')
	}
	const scopeError = connectOauthScopeError(input.config)
	if (scopeError) throw new Error(scopeError)
	persistConnectOauthConfig(input.config)
	if (!input.config.authorizeUrl) {
		throw new Error('Authorize URL is required for this OAuth flow.')
	}
	const url = new URL(input.config.authorizeUrl)
	url.searchParams.set('response_type', 'code')
	const clientId = input.config.clientId.trim()
	if (!clientId) {
		throw new Error('Missing client ID. Save it before connecting.')
	}
	url.searchParams.set('client_id', clientId)
	url.searchParams.set('redirect_uri', input.redirectUri)
	const authorizeHost = pickAuthorizeScopeHost([
		input.config.authorizeHost,
		safeParseHost(input.config.authorizeUrl ?? ''),
		safeParseHost(input.config.deviceAuthorizationUrl ?? ''),
	])
	const resolvedScopes = resolveAuthorizeRequestScopes({
		scopes: input.config.scopes,
		authorizeHost,
		// Last-chance fill for BYO; platform empty selections stay empty and
		// error when the host requires scopes instead of redirecting.
		fillDefaults: !input.config.platformAppSlug,
	})
	if (!resolvedScopes.ok) {
		throw new Error(resolvedScopes.error)
	}
	if (resolvedScopes.scopes.length > 0) {
		url.searchParams.set(
			'scope',
			resolvedScopes.scopes.join(input.config.scopeSeparator),
		)
	}
	const state = createConnectOauthState(
		getConnectOauthStateKey(input.config.providerKey),
	)
	url.searchParams.set('state', state)
	if (input.config.usePkce) {
		const verifier = createCodeVerifier()
		sessionStorage.setItem(
			getConnectOauthPkceKey(input.config.providerKey),
			verifier,
		)
		const challenge = await createCodeChallenge(verifier)
		url.searchParams.set('code_challenge_method', 'S256')
		url.searchParams.set('code_challenge', challenge)
	}
	for (const [key, value] of Object.entries({
		...input.config.extraAuthorizeParams,
		...input.config.authorizeParamOverrides,
	})) {
		if (!key) continue
		if (reservedAuthorizeParams.has(key.toLowerCase())) continue
		url.searchParams.set(key, value)
	}
	if (input.config.loginHint) {
		url.searchParams.set('login_hint', input.config.loginHint)
	}
	return url.toString()
}

async function exchangeConnectOauthCode(
	nextConfig: ConnectOauthConfig,
	code: string,
	redirectUri: string,
	orgSlug: string | null = null,
	onSaveSettled?: () => void,
	confirmation?: SubmissionScope,
): Promise<OAuthExchangeResult> {
	const params = new URLSearchParams()
	params.set('grant_type', 'authorization_code')
	const clientId = nextConfig.clientId.trim()
	if (!clientId) {
		return { ok: false, status: 0, error: 'Missing client ID.' }
	}
	params.set('client_id', clientId)
	params.set('code', code)
	params.set('redirect_uri', redirectUri)
	if (nextConfig.usePkce) {
		const verifier = sessionStorage.getItem(
			getConnectOauthPkceKey(nextConfig.providerKey),
		)
		if (!verifier) {
			return { ok: false, status: 0, error: 'Missing PKCE verifier.' }
		}
		params.set('code_verifier', verifier)
	}
	if (nextConfig.platformAppSlug && !nextConfig.pinnedAppSlug) {
		// The host exchanges the code and stores the result in one request.
		// The browser receives only a connection summary.
		const verifier = params.get('code_verifier')
		const attemptId =
			confirmation &&
			beginSubmission(
				confirmation,
				nextConfig.provider,
				nextConfig.platformAppSlug,
			)
		const saved = await connectOAuth({
			data: {
				orgSlug: orgSlug ?? undefined,
				fields: {
					provider: nextConfig.provider,
					platformAppSlug: nextConfig.platformAppSlug,
					clientId,
					scopes: nextConfig.scopes,
					platformCode: {
						code,
						redirectUri,
						...(attemptId ? { attemptId } : {}),
						...(verifier ? { verifier } : {}),
					},
				},
			},
		})
			.catch((error: unknown) => {
				if (attemptId && confirmation && isPermissionDeniedError(error))
					forgetSubmission(confirmation, attemptId)
				if (attemptId && isBrowserFetchNetworkError(error))
					throw new Error(
						'Connection interrupted. Check Credentials before starting another sign-in.',
						{ cause: error },
					)
				throw error
			})
			.finally(onSaveSettled)
		if (saved.ok === false) {
			if (attemptId && confirmation) forgetSubmission(confirmation, attemptId)
			return saved
		}
		// The caller may have left while the host saved the grant. Only a
		// callback that displays the result can acknowledge a successful save.
		return { ok: true, saved: readSavedConnection(saved), attemptId }
	}
	const payload = (await exchangeOAuthToken({
		data: {
			orgSlug: orgSlug ?? undefined,
			fields: {
				tokenUrl: nextConfig.tokenUrl,
				params: params.toString(),
				flow: nextConfig.flow,
				tokenExchangeStyle: nextConfig.tokenExchangeStyle,
				provider: nextConfig.provider,
				appSlug: nextConfig.appSlug,
				allowedHosts: nextConfig.allowedHosts,
				...(nextConfig.pinnedAppSlug
					? { pinnedAppSlug: nextConfig.pinnedAppSlug }
					: {}),
			},
		},
	})) as Record<string, unknown>
	return { ok: true, data: payload, status: 200 }
}

async function saveConnectOauthApp(
	nextConfig: ConnectOauthConfig,
	clientSecret?: string,
	orgSlug: string | null = null,
	options: { replaceLiveConnection?: boolean; newConnection?: boolean } = {},
): Promise<SaveOauthAppResult> {
	const extraAuthorizeParams = options.newConnection
		? {
				...nextConfig.extraAuthorizeParams,
				...nextConfig.authorizeParamOverrides,
			}
		: nextConfig.extraAuthorizeParams
	const payload = (await saveOAuthApp({
		data: {
			orgSlug: orgSlug ?? undefined,
			fields: {
				provider: nextConfig.provider,
				appSlug: options.newConnection ? undefined : nextConfig.appSlug,
				authorizeUrl: nextConfig.authorizeUrl,
				...(nextConfig.deviceAuthorizationUrl
					? { deviceAuthorizationUrl: nextConfig.deviceAuthorizationUrl }
					: {}),
				tokenUrl: nextConfig.tokenUrl,
				apiBaseUrl: nextConfig.apiBaseUrl,
				flow: nextConfig.flow,
				usePkce: nextConfig.usePkce,
				tokenExchangeStyle: nextConfig.tokenExchangeStyle,
				clientId: nextConfig.clientId,
				...(clientSecret ? { clientSecret } : {}),
				scopeSeparator: nextConfig.scopeSeparator,
				extraAuthorizeParams,
				...(options.replaceLiveConnection
					? { replaceLiveConnection: true }
					: {}),
				...(options.newConnection ? { newConnection: true } : {}),
			},
		},
	})) as Record<string, unknown>

	const app = payload.app
	if (
		!app ||
		typeof app !== 'object' ||
		!('clientId' in app) ||
		typeof app.clientId !== 'string' ||
		!('slug' in app) ||
		typeof app.slug !== 'string'
	) {
		return { ok: false, error: 'Unable to save OAuth app configuration.' }
	}
	return {
		ok: true,
		clientId: app.clientId,
		appSlug: app.slug,
		extraAuthorizeParams,
	}
}

/**
 * Start RFC 8628 device authorization. Never logs or returns `device_code`.
 */
export async function startConnectOauthDevice(input: {
	config: ConnectOauthConfig
	orgSlug: string | null
}): Promise<ConnectOauthDeviceStartResult> {
	const { config, orgSlug } = input
	const scopeError = connectOauthScopeError(config)
	if (scopeError) return { ok: false, error: scopeError }
	try {
		const payload = (await startDeviceConnect({
			data: {
				orgSlug: orgSlug ?? undefined,
				fields: {
					provider: config.provider,
					appSlug: config.appSlug,
					...(config.platformAppSlug
						? { platformAppSlug: config.platformAppSlug }
						: {}),
					authorizeUrl: config.authorizeUrl,
					deviceAuthorizationUrl: config.deviceAuthorizationUrl,
					tokenUrl: config.tokenUrl,
					apiBaseUrl: config.apiBaseUrl,
					scopes: config.scopes,
					scopeSeparator: config.scopeSeparator,
					extraAuthorizeParams: {
						...config.extraAuthorizeParams,
						...config.authorizeParamOverrides,
					},
					usePkce: config.usePkce,
					tokenExchangeStyle: config.tokenExchangeStyle,
					clientId: config.clientId,
					allowedHosts: config.allowedHosts,
					...(readConnectOauthReplaceLive(config.providerKey)
						? { replaceLiveConnection: true }
						: {}),
				},
			},
		})) as Record<string, unknown>
		if (payload.ok === false) {
			return {
				ok: false,
				error:
					typeof payload.error === 'string'
						? payload.error
						: 'Unable to start device authorization.',
			}
		}
		if (
			typeof payload.sessionId !== 'string' ||
			typeof payload.userCode !== 'string' ||
			typeof payload.verificationUri !== 'string' ||
			typeof payload.expiresIn !== 'number' ||
			typeof payload.interval !== 'number'
		) {
			return { ok: false, error: 'Unable to start device authorization.' }
		}
		return {
			ok: true,
			sessionId: payload.sessionId,
			userCode: payload.userCode,
			verificationUri: payload.verificationUri,
			verificationUriComplete:
				typeof payload.verificationUriComplete === 'string'
					? payload.verificationUriComplete
					: null,
			expiresIn: payload.expiresIn,
			interval: payload.interval,
		}
	} catch (error) {
		return {
			ok: false,
			error:
				error instanceof Error
					? error.message
					: 'Unable to start device authorization.',
		}
	}
}

/**
 * Poll device authorization. Never logs or returns `device_code`.
 */
export async function pollConnectOauthDevice(input: {
	sessionId: string
	orgSlug: string | null
}): Promise<ConnectOauthDevicePollResult> {
	try {
		const payload = (await pollDeviceConnect({
			data: {
				orgSlug: input.orgSlug ?? undefined,
				fields: { sessionId: input.sessionId },
			},
		})) as Record<string, unknown>
		if (payload.ok === false) {
			const status = typeof payload.status === 'string' ? payload.status : null
			const failureStatus =
				status === 'access_denied' ||
				status === 'expired_token' ||
				status === 'invalid_session' ||
				status === 'rate_limited' ||
				status === 'provider_error' ||
				status === 'persist_failed'
					? status
					: 'unknown'
			return {
				ok: false,
				status: failureStatus,
				error:
					typeof payload.error === 'string'
						? payload.error
						: 'Unable to poll device authorization.',
			}
		}
		const status = typeof payload.status === 'string' ? payload.status : null
		if (status === 'authorization_pending' || status === 'slow_down') {
			return {
				ok: true,
				status,
				interval: typeof payload.interval === 'number' ? payload.interval : 5,
				expiresIn:
					typeof payload.expiresIn === 'number' ? payload.expiresIn : 0,
			}
		}
		if (status === 'approved') {
			return {
				ok: true,
				status: 'approved',
				accessTokenSaved: payload.accessTokenSaved === true,
				refreshTokenSaved: payload.refreshTokenSaved === true,
				hostApprovalLinks: payload.hostApprovalLinks,
				nextSteps: payload.nextSteps,
			}
		}
		const failureStatus =
			status === 'access_denied' ||
			status === 'expired_token' ||
			status === 'invalid_session' ||
			status === 'rate_limited' ||
			status === 'provider_error' ||
			status === 'persist_failed'
				? status
				: 'unknown'
		return {
			ok: false,
			status: failureStatus,
			error:
				typeof payload.error === 'string'
					? payload.error
					: 'Unable to poll device authorization.',
		}
	} catch (error) {
		const message =
			error instanceof Error
				? error.message
				: 'Unable to poll device authorization.'
		const lower = message.toLowerCase()
		const status = lower.includes('denied')
			? 'access_denied'
			: lower.includes('expired')
				? 'expired_token'
				: lower.includes('invalid session') || lower.includes('session')
					? 'invalid_session'
					: lower.includes('persist')
						? 'persist_failed'
						: lower.includes('rate')
							? 'rate_limited'
							: 'unknown'
		return { ok: false, status, error: message }
	}
}

export const connectOauthPageCss = {
	...stackedPageCss,
	maxWidth: '32rem',
	margin: '0 auto',
}

export const connectOauthHeaderCss = {
	...pageHeaderCss,
	justifyItems: 'center',
	textAlign: 'center' as const,
}

export const connectOauthEyebrowCss = pageEyebrowCss

export const connectOauthAdvancedDetailsCss = {
	...accountDisclosureCss,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

export const connectOauthRedirectUriCardCss = {
	...cardCss,
	border: `1px solid ${colors.primary}`,
}

export const connectOauthRedirectUriValueCss = {
	...insetCardCss,
	margin: 0,
	whiteSpace: 'pre-wrap' as const,
	wordBreak: 'break-all' as const,
	fontFamily: 'monospace',
	fontSize: typography.fontSize.base,
	fontWeight: typography.fontWeight.medium,
}
