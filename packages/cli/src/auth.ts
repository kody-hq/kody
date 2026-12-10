import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from 'node:http'
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import { isScopedApiToken, notAuthenticatedMessage } from './api-token.js'
import { SavedCredentialExpiredError } from './cli-credential.js'
import {
	accessTokenSkewMs,
	cliRedirectUrl,
	defaultApiUrl,
	defaultMcpUrl,
	loginTimeoutMs,
} from './defaults.js'
import {
	discoverLoginIdentity,
	type LoginIdentity,
} from './discover-login-identity.js'
import {
	CredentialDirError,
	credentialDirFor,
	ensureCredentialDirWritable,
	isCredentialFolderError,
} from './credential-dir.js'
import { discoverOrgSlugFromAccessToken } from './discover-org.js'
import {
	loginCallbackErrorFromOAuthError,
	renderLoginCallbackPage,
	type LoginCallbackAccount,
	type LoginCallbackErrorKind,
} from './login-callback-page.js'
import { orgSlugFromFlag } from './oauth-provider.js'
import {
	buildCliAuthorizationUrl,
	createPkcePair,
	discoverCliAuthorizationServer,
	exchangeAuthorizationCode,
	pollDeviceAuthorization,
	refreshOAuthTokens,
	startDeviceAuthorization,
	type OAuthTokenSet,
} from './oauth-browser.js'
import { OpenApiError, openApiGet, openApiRequest } from './open-api-client.js'
import { openUrl } from './open-url.js'
import { redactError } from './redact.js'
import {
	legacyCredentialAccount,
	loadCredentialStore,
	loadCredentials,
	loadPendingCredentials,
	promotePendingOrg,
	saveCredentials,
	saveInteractiveLogin,
	withCredentialAccount,
	withOwningCredentialAccount,
	type SecretBackend,
	type StoreResolution,
	type StoredCredentials,
} from './store.js'

export type LoginOptions = {
	mcpUrl?: string
	/** Organization slug. Omit to let the server bind the sole or signup org. */
	org?: string
	openBrowser?: boolean
	backend?: SecretBackend
	resolution?: StoreResolution
	timeoutMs?: number
	now?: () => number
	fetchFn?: typeof fetch
	/**
	 * Called with the sign-in URL every time, before the browser is opened, so
	 * the CLI can always print it as a fallback.
	 */
	onAuthorizationUrl?: (url: URL) => void
	/**
	 * Called after trying to open the browser. `opened` is false when the
	 * system opener failed, so the CLI can tell the user to use the printed URL.
	 */
	onBrowserOpenResult?: (result: { opened: boolean }) => void
	/** Test seam for opening the browser. Defaults to {@link openUrl}. */
	openUrlFn?: (url: string) => Promise<boolean>
	/** Test seam: platform used for the fix steps in folder errors. */
	platform?: NodeJS.Platform
	/**
	 * Test seam: resolve org + account after the code exchange so the localhost
	 * callback page can show them (and multi-org storage can name the login).
	 * Defaults to `metaGetCurrentUser` via {@link discoverLoginIdentity}.
	 */
	/** Open API origin that mints the device token. Defaults to the paired API. */
	apiUrl?: string
	/** Device token lifetime. Defaults to long (interactive login). */
	lifetime?: 'short' | 'long'
	addAccount?: boolean
	discoverIdentity?: (input: {
		mcpUrl: string
		accessToken: string
		apiUrl?: string
		org?: string
		fetchFn?: typeof fetch
	}) => Promise<LoginIdentity>
}

export function isAccessTokenExpired(
	credentials: StoredCredentials,
	now: number = Date.now(),
): boolean {
	if (!credentials.expiresAt) return false
	return now + accessTokenSkewMs >= credentials.expiresAt
}

export function credentialsFromTokens(input: {
	mcpUrl: string
	resource: string
	authorizationServerUrl: string
	client: { client_id: string; client_secret?: string }
	tokens: {
		access_token: string
		token_type?: string
		refresh_token?: string
		expires_in?: number
		scope?: string
	}
	previous?: StoredCredentials
	org?: string
	now?: number
}): StoredCredentials {
	const now = input.now ?? Date.now()
	const expiresAt =
		typeof input.tokens.expires_in === 'number'
			? now + input.tokens.expires_in * 1000
			: input.previous?.expiresAt
	const org = input.org ?? input.previous?.org
	return {
		version: 1,
		mcpUrl: input.mcpUrl,
		...(org ? { org } : {}),
		resource: input.resource,
		authorizationServerUrl: input.authorizationServerUrl,
		clientId: input.client.client_id,
		clientSecret:
			'client_secret' in input.client
				? input.client.client_secret
				: input.previous?.clientSecret,
		accessToken: input.tokens.access_token,
		refreshToken: input.tokens.refresh_token ?? input.previous?.refreshToken,
		tokenType: input.tokens.token_type ?? 'bearer',
		expiresAt,
		scope: input.tokens.scope ?? input.previous?.scope,
	}
}

function deviceCredentials(input: {
	mcpUrl: string
	apiUrl: string
	authorizationServerUrl: string
	token: string
	expiresAt: number | undefined
	scopes: Array<string>
	previous?: StoredCredentials
	org?: string
	orgBinding?: 'org' | 'user'
}): StoredCredentials {
	const org = input.org ?? input.previous?.org
	const orgBinding = input.orgBinding ?? input.previous?.orgBinding
	return {
		version: 1,
		mcpUrl: input.mcpUrl,
		...(org ? { org } : {}),
		resource: input.mcpUrl,
		authorizationServerUrl: input.authorizationServerUrl,
		clientId: new URL(
			'/oauth/cli-client-metadata.json',
			input.authorizationServerUrl,
		).href,
		accessToken: input.token,
		tokenType: 'bearer',
		expiresAt: input.expiresAt,
		scope: input.scopes.join(' '),
		apiUrl: new URL(input.apiUrl).origin,
		...(orgBinding ? { orgBinding } : {}),
	}
}

async function mintDeviceToken(input: {
	apiUrl: string
	oauthAccessToken: string
	lifetime: 'short' | 'long'
	fetchFn?: typeof fetch
}): Promise<{
	token: string
	expiresAt?: number
	scopes: Array<string>
	loginOrg?: string
	orgBinding?: 'org' | 'user'
}> {
	const minted = await openApiRequest({
		token: input.oauthAccessToken,
		apiUrl: input.apiUrl,
		fetchFn: input.fetchFn,
		method: 'POST',
		path: 'v1/tokens/device',
		body: { lifetime: input.lifetime, name: deviceTokenName() },
	})
	if (!minted || typeof minted !== 'object' || Array.isArray(minted)) {
		throw new Error('Device token mint returned no token.')
	}
	const record = minted as {
		token?: unknown
		expires_at?: unknown
		scopes?: unknown
		login_org?: { slug?: unknown } | null
		org_binding?: unknown
	}
	if (
		typeof record.token !== 'string' ||
		!record.token.startsWith('kody_at_')
	) {
		throw new Error('Device token mint did not return a kody_at_ token.')
	}
	const expiresAt =
		typeof record.expires_at === 'string'
			? Date.parse(record.expires_at)
			: undefined
	const scopes = Array.isArray(record.scopes)
		? record.scopes.filter(
				(scope): scope is string => typeof scope === 'string',
			)
		: []
	const loginOrg =
		typeof record.login_org?.slug === 'string' && record.login_org.slug.trim()
			? record.login_org.slug.trim()
			: undefined
	const orgBinding =
		record.org_binding === 'user' || record.org_binding === 'org'
			? record.org_binding
			: undefined
	return {
		token: record.token,
		...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
		scopes,
		...(loginOrg ? { loginOrg } : {}),
		...(orgBinding ? { orgBinding } : {}),
	}
}

export function refreshStoredCredentials(
	input: Parameters<typeof refreshCredentialsForAccount>[0],
): Promise<StoredCredentials> {
	return withOwningCredentialAccount(input.credentials, () =>
		refreshCredentialsForAccount(input),
	)
}

async function refreshCredentialsForAccount(input: {
	credentials: StoredCredentials
	org?: string
	backend?: SecretBackend
	resolution?: StoreResolution
	now?: number
	fetchFn?: typeof fetch
	apiUrl?: string
}): Promise<StoredCredentials> {
	const { credentials } = input
	if (isScopedApiToken(credentials.accessToken)) {
		if (!isAccessTokenExpired(credentials, input.now)) return credentials
		if (credentials.oidc) {
			const { reexchangeOidcCredentials } = await import('./oidc-exchange.js')
			const exchanged = await reexchangeOidcCredentials({
				credentials,
				...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
				...(input.backend ? { backend: input.backend } : {}),
				...(input.resolution ? { resolution: input.resolution } : {}),
			})
			if (exchanged) return exchanged
			// A manual exchange cannot renew, so use it until it actually expires.
			const now = input.now ?? Date.now()
			if (credentials.expiresAt && now < credentials.expiresAt) {
				return credentials
			}
			throw new SavedCredentialExpiredError(credentials)
		}
		const slid = await adoptSlidingDeviceExpiry(input)
		if (slid) return slid
		throw new SavedCredentialExpiredError(credentials)
	}
	if (!credentials.refreshToken) {
		throw new Error('No refresh token is stored. Run `kody login`.')
	}
	const refreshed = await refreshOAuthTokens({
		issuer: credentials.authorizationServerUrl,
		mcpUrl: credentials.mcpUrl,
		refreshToken: credentials.refreshToken,
		fetchFn: input.fetchFn,
	})
	const apiUrl = input.apiUrl ?? credentials.apiUrl ?? defaultApiUrl
	const device = await mintDeviceToken({
		apiUrl,
		oauthAccessToken: refreshed.accessToken,
		lifetime: 'long',
		fetchFn: input.fetchFn,
	})
	const next = deviceCredentials({
		mcpUrl: credentials.mcpUrl,
		apiUrl,
		authorizationServerUrl: refreshed.issuer,
		token: device.token,
		expiresAt: device.expiresAt,
		scopes: device.scopes,
		previous: credentials,
		org: credentials.org ?? device.loginOrg,
		orgBinding: device.orgBinding,
	})
	saveCredentials(next, input.backend, input.resolution, {
		activate: false,
		apiUrl,
	})
	return next
}

/**
 * Finish silent v1→multi-org migration when a pending session has no slug yet.
 * Best-effort: failures leave pending in place so commands still work.
 */
export async function resolvePendingOrgSlug(input: {
	mcpUrl?: string
	apiUrl?: string
	backend?: SecretBackend
	resolution?: StoreResolution
	now?: number
	fetchFn?: typeof fetch
	discoverOrg?: (input: {
		mcpUrl: string
		accessToken: string
		fetchFn?: typeof fetch
	}) => Promise<string>
}): Promise<string | null> {
	const mcpUrl = input.mcpUrl ?? defaultMcpUrl
	const storeOptions = input.apiUrl ? { apiUrl: input.apiUrl } : undefined
	const snapshot = loadCredentialStore(
		mcpUrl,
		input.backend,
		input.resolution,
		storeOptions,
	)
	if (!snapshot?.pending) return snapshot?.activeOrg ?? null
	let pending = loadPendingCredentials(
		mcpUrl,
		input.backend,
		input.resolution,
		storeOptions,
	)
	if (!pending) return snapshot.activeOrg ?? null
	const original = pending
	if (isAccessTokenExpired(pending, input.now)) {
		if (!pending.refreshToken) return null
		try {
			pending = await refreshStoredCredentials({
				credentials: pending,
				backend: input.backend,
				resolution: input.resolution,
				now: input.now,
				fetchFn: input.fetchFn,
				apiUrl: input.apiUrl,
			})
		} catch {
			return null
		}
	}
	const discover = input.discoverOrg ?? discoverOrgSlugFromAccessToken
	try {
		const slug = await discover({
			mcpUrl,
			accessToken: pending.accessToken,
			fetchFn: input.fetchFn,
		})
		withOwningCredentialAccount(original, () =>
			promotePendingOrg(
				mcpUrl,
				slug,
				input.backend,
				input.resolution,
				storeOptions,
			),
		)
		return slug
	} catch {
		return null
	}
}

export async function ensureFreshCredentials(input: {
	mcpUrl?: string
	apiUrl?: string
	org?: string
	allowUserOwnedFallback?: boolean
	backend?: SecretBackend
	resolution?: StoreResolution
	now?: number
	fetchFn?: typeof fetch
	discoverOrg?: (input: {
		mcpUrl: string
		accessToken: string
		fetchFn?: typeof fetch
	}) => Promise<string>
}): Promise<StoredCredentials> {
	const mcpUrl = input.mcpUrl ?? defaultMcpUrl
	await resolvePendingOrgSlug({
		mcpUrl,
		apiUrl: input.apiUrl,
		backend: input.backend,
		resolution: input.resolution,
		now: input.now,
		fetchFn: input.fetchFn,
		discoverOrg: input.discoverOrg,
	})
	const credentials = loadCredentials(mcpUrl, input.backend, input.resolution, {
		org: input.org,
		allowUserOwnedFallback:
			input.allowUserOwnedFallback ??
			process.env.KODY_CREDENTIAL_SOURCE !== 'login',
		...(input.apiUrl ? { apiUrl: input.apiUrl } : {}),
	})
	if (!credentials) {
		if (input.org) {
			throw new Error(
				`No login stored for org "${input.org}". Run \`kody login --org ${input.org}\` (or \`kody auth bootstrap --code …\` / \`kody org use ${input.org}\` after logging in).`,
			)
		}
		throw new Error(notAuthenticatedMessage())
	}
	if (!isAccessTokenExpired(credentials, input.now)) {
		return credentials
	}
	return await refreshStoredCredentials({
		credentials,
		org: input.org,
		backend: input.backend,
		resolution: input.resolution,
		now: input.now,
		fetchFn: input.fetchFn,
		apiUrl: input.apiUrl,
	})
}

/**
 * Credentials for Open API calls. A still-valid OAuth access token is exchanged
 * for a device `kody_at_` immediately — Open API routes reject MCP OAuth.
 * Local execute keeps {@link ensureFreshCredentials} so an unexpired OAuth
 * session can still reach the local-execute routes that allow it.
 */
export async function ensureOpenApiCredentials(
	input: Parameters<typeof ensureFreshCredentials>[0],
): Promise<StoredCredentials> {
	const credentials = await ensureFreshCredentials(input)
	if (isScopedApiToken(credentials.accessToken)) return credentials
	return refreshStoredCredentials({
		credentials,
		backend: input.backend,
		resolution: input.resolution,
		now: input.now,
		fetchFn: input.fetchFn,
		apiUrl: input.apiUrl,
	})
}

async function adoptSlidingDeviceExpiry(input: {
	credentials: StoredCredentials
	org?: string
	backend?: SecretBackend
	resolution?: StoreResolution
	now?: number
	fetchFn?: typeof fetch
	apiUrl?: string
}): Promise<StoredCredentials | null> {
	const { credentials } = input
	const probeOrgs: Array<string | undefined> = []
	if (input.org) probeOrgs.push(input.org)
	if (credentials.org && credentials.org !== input.org) {
		probeOrgs.push(credentials.org)
	}
	if (probeOrgs.length === 0) probeOrgs.push(undefined)
	const apiUrl = input.apiUrl ?? credentials.apiUrl ?? defaultApiUrl
	for (let i = 0; i < probeOrgs.length; i += 1) {
		const probeOrg = probeOrgs[i]
		try {
			const current = await openApiGet({
				token: credentials.accessToken,
				apiUrl,
				path: 'v1/tokens/current',
				fetchFn: input.fetchFn,
				...(probeOrg ? { org: probeOrg } : {}),
			})
			if (!current || typeof current !== 'object' || Array.isArray(current)) {
				return null
			}
			const expiresAt = Date.parse(
				typeof (current as { expires_at?: unknown }).expires_at === 'string'
					? (current as { expires_at: string }).expires_at
					: '',
			)
			const now = input.now ?? Date.now()
			if (!Number.isFinite(expiresAt) || expiresAt <= now) return null
			const next = { ...credentials, apiUrl: new URL(apiUrl).origin, expiresAt }
			saveCredentials(next, input.backend, input.resolution, {
				activate: false,
				apiUrl,
			})
			return next
		} catch (error) {
			if (
				error instanceof OpenApiError &&
				(error.status === 401 || error.status === 403)
			) {
				if (i + 1 < probeOrgs.length) continue
				return null
			}
			throw error
		}
	}
	return null
}

function startCallbackServer(redirectUri: URL): Promise<Server> {
	return new Promise((resolve, reject) => {
		const server = createServer()
		const port = Number(redirectUri.port)
		server.listen(port, redirectUri.hostname, () => resolve(server))
		server.on('error', (error) => {
			if ('code' in error && error.code === 'EADDRINUSE') {
				reject(
					new Error(
						`Login callback port ${port} is in use. Stop the other listener and retry, or run \`kody login --device\`, which needs no local port.`,
					),
				)
				return
			}
			reject(error)
		})
	})
}

type CallbackSuccess = {
	code: string
	iss?: string
	/**
	 * Hold the browser response open until exchange + identity resolve, then
	 * write the designed success/error page (never echoes code/tokens).
	 */
	complete: (page: Parameters<typeof renderLoginCallbackPage>[0]) => void
}

function sendCallbackHtml(
	response: ServerResponse,
	status: number,
	page: Parameters<typeof renderLoginCallbackPage>[0],
): void {
	if (response.headersSent) return
	response.writeHead(status, {
		'Content-Type': 'text/html; charset=utf-8',
		'Cache-Control': 'no-store',
	})
	response.end(renderLoginCallbackPage(page))
}

function waitForCallback(input: {
	server: Server
	redirectUri: URL
	expectedState: string
	timeoutMs: number
}): Promise<CallbackSuccess> {
	return new Promise((resolve, reject) => {
		let settled = false
		let pendingResponse: ServerResponse | undefined

		const closeServer = () => {
			input.server.close()
		}

		const rejectOnce = (error: Error) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			closeServer()
			reject(error)
		}

		const resolveOnce = (result: CallbackSuccess) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			resolve(result)
		}

		const timer = setTimeout(() => {
			if (pendingResponse && !pendingResponse.headersSent) {
				sendCallbackHtml(pendingResponse, 408, {
					kind: 'error',
					error: 'expired',
				})
			}
			rejectOnce(new Error('Timed out waiting for the browser login.'))
		}, input.timeoutMs)

		input.server.on(
			'request',
			(request: IncomingMessage, response: ServerResponse) => {
				try {
					const url = new URL(request.url ?? '/', input.redirectUri)
					if (url.pathname !== input.redirectUri.pathname) {
						response.writeHead(404).end('Not found')
						return
					}
					const error = url.searchParams.get('error')
					if (error) {
						const description = url.searchParams.get('error_description') ?? ''
						const kind = loginCallbackErrorFromOAuthError(error)
						sendCallbackHtml(response, 400, { kind: 'error', error: kind })
						rejectOnce(new Error(description || error))
						return
					}
					const state = url.searchParams.get('state')
					const code = url.searchParams.get('code')
					const iss = url.searchParams.get('iss') ?? undefined
					if (state !== input.expectedState || !code) {
						const kind: LoginCallbackErrorKind =
							state && state !== input.expectedState
								? 'state_mismatch'
								: 'failed'
						sendCallbackHtml(response, 400, { kind: 'error', error: kind })
						rejectOnce(new Error('OAuth callback missing code or state.'))
						return
					}
					pendingResponse = response
					resolveOnce({
						code,
						...(iss ? { iss } : {}),
						complete(page) {
							sendCallbackHtml(
								response,
								page.kind === 'success' ? 200 : 400,
								page,
							)
							closeServer()
						},
					})
				} catch (error) {
					rejectOnce(redactError(error))
				}
			},
		)
	})
}

type FinishLoginInput = {
	options: LoginOptions
	mcpUrl: string
	apiUrl: string
	orgHint: string | undefined
	credentialDir: string | undefined
	tokens: OAuthTokenSet
	/** Lets the browser flow show its error page before the throw. */
	fail: (error: LoginCallbackErrorKind) => void
}

/**
 * Shared tail of `kody login` (browser) and `kody login --device`: exchange
 * the CLI OAuth access token for the device API token (ADR 0076), resolve the
 * org and account, and save the credentials.
 */
async function finishLoginWithOAuthTokens(input: FinishLoginInput) {
	const { options, mcpUrl, apiUrl, orgHint, credentialDir, tokens } = input
	const device = await mintDeviceToken({
		apiUrl,
		oauthAccessToken: tokens.accessToken,
		lifetime: options.lifetime ?? 'long',
		fetchFn: options.fetchFn,
	})

	let org = device.loginOrg ?? orgHint
	let account: LoginCallbackAccount | undefined
	let personId: string | undefined
	const discover = options.discoverIdentity ?? discoverLoginIdentity
	try {
		const boundOrg = org
		const identity = await discover({
			mcpUrl,
			apiUrl,
			accessToken: device.token,
			fetchFn: options.fetchFn,
			...(boundOrg ? { org: boundOrg } : {}),
		})
		if (orgHint && identity.org !== orgHint) {
			input.fail('failed')
			throw new Error(
				`Login was bound to org "${identity.org}" but \`--org ${orgHint}\` was requested.`,
			)
		}
		org = identity.org
		account = identity.account
		personId = identity.personId
	} catch (error) {
		// Org mismatch always fails. Soft-fail other discovery errors only
		// when we can still name the login (--org) or park a sole pending
		// migration (no named orgs yet). Otherwise a nameless pending
		// beside existing orgs would never become active.
		if (
			error instanceof Error &&
			error.message.startsWith('Login was bound to org ')
		) {
			throw error
		}
		if (!org) {
			const existing = loadCredentialStore(
				mcpUrl,
				options.backend,
				options.resolution,
				{ apiUrl },
			)
			if (existing && Object.keys(existing.orgs).length > 0) {
				input.fail('failed')
				throw new Error(
					'Could not determine the organization for this login. Re-run with `kody login --org <slug>`.',
				)
			}
		}
	}

	const credentials = deviceCredentials({
		mcpUrl,
		apiUrl,
		authorizationServerUrl: tokens.issuer,
		token: device.token,
		expiresAt: device.expiresAt,
		scopes: device.scopes,
		org,
		orgBinding: device.orgBinding,
	})
	let saved: ReturnType<typeof saveCredentials>
	try {
		const legacy =
			personId &&
			withCredentialAccount(legacyCredentialAccount, () =>
				loadCredentials(mcpUrl, options.backend, options.resolution, {
					apiUrl,
				}),
			)
		const legacyIdentity = legacy
			? await discover({
					mcpUrl,
					apiUrl,
					accessToken: legacy.accessToken,
					...(legacy.org ? { org: legacy.org } : {}),
					fetchFn: options.fetchFn,
				}).catch(() => undefined)
			: undefined
		saved = saveInteractiveLogin(credentials, {
			apiUrl,
			backend: options.backend,
			resolution: options.resolution,
			requireNewAccount: options.addAccount,
			...(personId
				? { identity: { id: personId, username: account?.username } }
				: {}),
			...(legacyIdentity?.personId
				? {
						legacyIdentity: {
							id: legacyIdentity.personId,
							username: legacyIdentity.account.username,
						},
					}
				: {}),
		})
	} catch (error) {
		input.fail('save_failed')
		if (isCredentialFolderError(error)) {
			throw new CredentialDirError({
				dir:
					credentialDir ?? credentialDirFor(mcpUrl, options.resolution, apiUrl),
				cause: redactError(error),
				phase: 'save',
				...(options.platform ? { platform: options.platform } : {}),
			})
		}
		throw new Error(
			`You approved the sign-in, but Kody could not save it on this computer. What went wrong: ${redactError(error).message}`,
			{ cause: error },
		)
	}

	return { credentials, saved, org, account }
}

export async function login(options: LoginOptions = {}): Promise<{
	credentials: StoredCredentials
	authorizationUrl: URL
	backendKind: 'keyring' | 'file'
	backendPath?: string
	org?: string
	account?: LoginCallbackAccount
}> {
	const mcpUrl = options.mcpUrl ?? defaultMcpUrl
	const apiUrl = options.apiUrl ?? defaultApiUrl
	const orgHint =
		options.org === undefined ? undefined : orgSlugFromFlag(options.org)
	// Check the credential folder before any browser step: a folder macOS (or
	// a stray sudo) made unwritable used to surface only after the user had
	// already approved the sign-in, as a generic "sign-in failed".
	const credentialDir =
		options.backend?.kind === 'file' && options.backend.path
			? dirname(options.backend.path)
			: options.backend
				? undefined
				: credentialDirFor(mcpUrl, options.resolution)
	if (credentialDir) {
		ensureCredentialDirWritable(
			credentialDir,
			options.platform ? { platform: options.platform } : {},
		)
	}
	const redirectUri = cliRedirectUrl()
	const expectedState = crypto.randomUUID()
	const issuer = new URL(mcpUrl).origin
	const authorizationServer = await discoverCliAuthorizationServer({
		issuer: new URL(issuer),
		fetchFn: options.fetchFn,
	})
	const pkce = await createPkcePair()
	const authorizationUrl = await buildCliAuthorizationUrl({
		authorizationServer,
		mcpUrl,
		redirectUri,
		state: expectedState,
		codeChallenge: pkce.challenge,
		forceLogin: options.addAccount,
		...(orgHint ? { org: orgHint } : {}),
	})
	const server = await startCallbackServer(redirectUri)
	options.onAuthorizationUrl?.(authorizationUrl)
	if (options.openBrowser !== false) {
		let opened = false
		try {
			opened = await (options.openUrlFn ?? openUrl)(authorizationUrl.href)
		} catch {
			opened = false
		}
		options.onBrowserOpenResult?.({ opened })
	}
	let completeCallback: CallbackSuccess['complete'] | undefined
	try {
		const callback = await waitForCallback({
			server,
			redirectUri,
			expectedState,
			timeoutMs: options.timeoutMs ?? loginTimeoutMs,
		})
		completeCallback = callback.complete
		const callbackUrl = new URL(redirectUri.href)
		callbackUrl.searchParams.set('code', callback.code)
		callbackUrl.searchParams.set('state', expectedState)
		if (callback.iss) callbackUrl.searchParams.set('iss', callback.iss)
		const tokens = await exchangeAuthorizationCode({
			authorizationServer,
			mcpUrl,
			redirectUri,
			callback: callbackUrl,
			state: expectedState,
			codeVerifier: pkce.verifier,
			fetchFn: options.fetchFn,
		})
		const finished = await finishLoginWithOAuthTokens({
			options,
			mcpUrl,
			apiUrl,
			orgHint,
			credentialDir,
			tokens,
			fail: (error) => {
				completeCallback?.({ kind: 'error', error })
				completeCallback = undefined
			},
		})
		const { credentials, saved, org, account } = finished

		completeCallback?.({
			kind: 'success',
			...(org ? { org } : {}),
			...(account ? { account } : {}),
		})
		completeCallback = undefined

		return {
			credentials,
			authorizationUrl,
			backendKind: saved.backend.kind,
			backendPath: saved.backend.path,
			...(org ? { org } : {}),
			...(account ? { account } : {}),
		}
	} catch (error) {
		completeCallback?.({ kind: 'error', error: 'failed' })
		server.close()
		throw redactError(error)
	}
}

export type DeviceLoginPrompt = {
	userCode: string
	verificationUri: string
	verificationUriComplete?: string
	expiresIn: number
}

export type DeviceLoginOptions = Omit<
	LoginOptions,
	'openBrowser' | 'onAuthorizationUrl' | 'onBrowserOpenResult' | 'openUrlFn'
> & {
	/** Called once with the code and URLs the person must open elsewhere. */
	onDeviceCode?: (prompt: DeviceLoginPrompt) => void
	/** Test seam for the poll wait. */
	sleep?: (ms: number) => Promise<void>
}

/**
 * `kody login --device`: OAuth 2.0 Device Authorization Grant (RFC 8628,
 * ADR 0082) for machines whose browser cannot reach the localhost callback.
 * The result is stored exactly like the browser flow (device API token).
 */
export async function loginWithDevice(
	options: DeviceLoginOptions = {},
): Promise<{
	credentials: StoredCredentials
	backendKind: 'keyring' | 'file'
	backendPath?: string
	org?: string
	account?: LoginCallbackAccount
}> {
	const mcpUrl = options.mcpUrl ?? defaultMcpUrl
	const apiUrl = options.apiUrl ?? defaultApiUrl
	const orgHint =
		options.org === undefined ? undefined : orgSlugFromFlag(options.org)
	const credentialDir =
		options.backend?.kind === 'file' && options.backend.path
			? dirname(options.backend.path)
			: options.backend
				? undefined
				: credentialDirFor(mcpUrl, options.resolution)
	if (credentialDir) {
		ensureCredentialDirWritable(
			credentialDir,
			options.platform ? { platform: options.platform } : {},
		)
	}
	try {
		const authorizationServer = await discoverCliAuthorizationServer({
			issuer: new URL(new URL(mcpUrl).origin),
			fetchFn: options.fetchFn,
		})
		const started = await startDeviceAuthorization({
			authorizationServer,
			mcpUrl,
			...(orgHint ? { org: orgHint } : {}),
			fetchFn: options.fetchFn,
		})
		options.onDeviceCode?.({
			userCode: started.user_code,
			verificationUri: started.verification_uri,
			...(started.verification_uri_complete
				? { verificationUriComplete: started.verification_uri_complete }
				: {}),
			expiresIn: started.expires_in,
		})
		const tokens = await pollDeviceAuthorization({
			authorizationServer,
			mcpUrl,
			deviceCode: started.device_code,
			intervalSeconds: started.interval ?? 5,
			expiresInSeconds: Math.min(
				started.expires_in,
				Math.ceil((options.timeoutMs ?? started.expires_in * 1000) / 1000),
			),
			fetchFn: options.fetchFn,
			...(options.now ? { now: options.now } : {}),
			...(options.sleep ? { sleep: options.sleep } : {}),
		})
		const { credentials, saved, org, account } =
			await finishLoginWithOAuthTokens({
				options,
				mcpUrl,
				apiUrl,
				orgHint,
				credentialDir,
				tokens,
				fail: () => {},
			})
		return {
			credentials,
			backendKind: saved.backend.kind,
			backendPath: saved.backend.path,
			...(org ? { org } : {}),
			...(account ? { account } : {}),
		}
	} catch (error) {
		throw redactError(error)
	}
}

/** Names a `kody login` token after this machine so Local reads can say which device read. */
export function deviceTokenName(host: string = hostname()): string {
	const clean = host
		.trim()
		.replace(/[^A-Za-z0-9._-]+/g, '-')
		.slice(0, 60)
	return clean ? `kody-cli on ${clean}` : 'kody-cli'
}
