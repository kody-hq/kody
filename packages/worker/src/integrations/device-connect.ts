/**
 * Resolve + start / poll + persist for RFC 8628 device OAuth.
 *
 * Shared by `/account/secrets.json` (`device_start` / `device_poll`) and MCP
 * `integrationDeviceConnectStart` / `integrationDeviceConnectPoll`.
 */
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import { normalizeAllowedHosts } from '#worker/secrets/allowed-hosts.ts'
import {
	assertScopesAllowedForPlatformApp,
	getAvailablePlatformApp,
} from '#worker/integrations/service.ts'
import { getPlatformOauthAppClientSecret } from '#worker/integrations/platform-apps.ts'
import { IntegrationConnectConflictError } from './credentials.ts'
import { readIntegrationConnectTarget } from './repo.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import type { buildConnectOauthNextSteps } from '#worker/integrations/connect-oauth-next-steps.ts'
import {
	persistConnectOauthTokens,
	resolveTokenEndpointClientSecret,
	type ConnectOauthHostApprovalLink,
} from '#worker/integrations/connect-oauth-persist.ts'
import {
	type DeviceCompletionReceipt,
	type DevicePollSuccess,
	completeDevicePendingSession,
	consumeDevicePendingSession,
	loadDevicePendingSession,
	pollDeviceAuthorization,
	startDeviceAuthorization,
	type DevicePollFailure,
	type DevicePollPending,
	type DeviceStartFailure,
	type DeviceStartSuccess,
} from '#worker/integrations/device-flow.ts'
import { resolveTokenExchangeStyle } from '#worker/integrations/oauth-token-exchange.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export type DeviceConnectStartInput = {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
	provider: string
	appSlug?: string | null
	platformAppSlug?: string | null
	tokenUrl?: string | null
	apiBaseUrl?: string | null
	authorizeUrl?: string | null
	deviceAuthorizationUrl?: string | null
	clientId?: string | null
	clientSecret?: string | null
	usePkce?: boolean | null
	scopes?: Array<string>
	scopeSeparator?: string | null
	extraAuthorizeParams?: Record<string, string>
	allowedHosts?: Array<string>
	tokenExchangeStyle?: string | null
	/** Website starts only; MCP device connects stay unguarded. */
	liveConnectionGuard?: { confirmed: boolean }
	fetchImpl?: typeof fetch
}

export type DeviceConnectStartResult = DeviceStartSuccess | DeviceStartFailure

export type DeviceConnectPollInput = {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
	sessionId: string
	fetchImpl?: typeof fetch
	nowMs?: number
	/** Re-checks the caller may still persist this session right before tokens land. */
	authorizePersist?: (session: DevicePollSuccess['session']) => Promise<void>
}

type DeviceConnectPollApproved = {
	ok: true
	status: 'approved'
	accessTokenSaved: true
	refreshTokenSaved: boolean
	allowedHosts: Array<string>
	hostApprovalLinks: Array<ConnectOauthHostApprovalLink>
	integrationName: string
	nextSteps: ReturnType<typeof buildConnectOauthNextSteps>
}

function approvedReceipt(
	receipt: DeviceCompletionReceipt,
): DeviceConnectPollApproved {
	return {
		ok: true,
		status: 'approved',
		accessTokenSaved: true,
		refreshTokenSaved: receipt.refreshTokenSaved,
		allowedHosts: receipt.allowedHosts,
		hostApprovalLinks: receipt.hostApprovalLinks,
		integrationName: receipt.integrationName,
		nextSteps: receipt.nextSteps as DeviceConnectPollApproved['nextSteps'],
	}
}

export type DeviceConnectPollResult =
	| DevicePollPending
	| DeviceConnectPollApproved
	| DevicePollFailure
	| { ok: false; status: 'persist_failed'; error: string; httpStatus: number }

export async function startIntegrationDeviceConnect(
	input: DeviceConnectStartInput,
): Promise<DeviceConnectStartResult> {
	const platformAppSlug = input.platformAppSlug?.trim() || null
	const platformApp = platformAppSlug
		? await getAvailablePlatformApp({
				env: input.env,
				slug: platformAppSlug,
			})
		: null
	if (platformAppSlug && !platformApp) {
		return {
			ok: false,
			error: 'Platform integration is not available.',
			status: 400,
		}
	}

	const provider = input.provider.trim()
	const tokenUrl = platformApp
		? platformApp.tokenUrl
		: input.tokenUrl?.trim() || null
	const apiBaseUrl = platformApp
		? platformApp.apiBaseUrl
		: input.apiBaseUrl?.trim() || null
	const authorizeUrl = platformApp
		? platformApp.authorizeUrl || null
		: input.authorizeUrl?.trim() || null
	const deviceAuthorizationUrl = platformApp
		? platformApp.deviceAuthorizationUrl
		: input.deviceAuthorizationUrl?.trim() || null
	const clientId = platformApp
		? platformApp.clientId
		: input.clientId?.trim() || null
	const usePkce = platformApp ? platformApp.usePkce : (input.usePkce ?? null)
	const scopes = input.scopes ?? []
	const scopeSeparator = platformApp
		? platformApp.scopeSeparator
		: (input.scopeSeparator ?? null)
	const extraAuthorizeParams = platformApp
		? platformApp.extraAuthorizeParams
		: (input.extraAuthorizeParams ?? {})
	const allowedHosts = normalizeAllowedHosts(
		platformApp
			? [
					...platformApp.requiredHosts,
					...(platformApp.apiBaseUrl
						? [safeParseHost(platformApp.apiBaseUrl) ?? '']
						: []),
				]
			: (input.allowedHosts ?? []),
	)

	if (!provider) {
		return { ok: false, error: 'Provider is required.', status: 400 }
	}
	if (!tokenUrl) {
		return { ok: false, error: 'Token URL is required.', status: 400 }
	}
	if (!clientId) {
		return { ok: false, error: 'Client ID is required.', status: 400 }
	}
	if (!deviceAuthorizationUrl) {
		return {
			ok: false,
			error: 'Device authorization URL is required.',
			status: 400,
		}
	}
	if (platformApp) {
		try {
			assertScopesAllowedForPlatformApp(platformApp, scopes)
		} catch (error) {
			return {
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Requested scopes are not allowed.',
				status: 400,
			}
		}
	}

	const ownerId = input.request.org.id
	let clientSecret: string | null = null
	const tokenExchangeStyle = resolveTokenExchangeStyle({
		tokenUrl,
		tokenExchangeStyle: platformApp
			? platformApp.tokenExchangeStyle
			: (input.tokenExchangeStyle ?? null),
	})
	if (platformApp) {
		clientSecret = await getPlatformOauthAppClientSecret({
			db: input.env.APP_DB,
			env: input.env,
			slug: platformApp.slug,
		})
	} else {
		clientSecret = await resolveTokenEndpointClientSecret({
			env: input.env,
			userId: ownerId,
			provider,
			appSlug: input.appSlug,
			clientId,
			tokenUrl,
			clientSecret: input.clientSecret,
			deviceAuthorizationUrl,
			tokenExchangeStyle,
		})
	}

	return startDeviceAuthorization({
		env: input.env,
		userId: ownerId,
		connectTarget: await readIntegrationConnectTarget({
			db: input.env.APP_DB,
			userId: ownerId,
			name: canonicalIntegrationName(provider),
		}),
		deviceAuthorizationUrl,
		tokenUrl,
		apiBaseUrl: apiBaseUrl ?? null,
		authorizeUrl,
		clientId,
		clientSecret,
		clientSecretFromInput: !platformApp && Boolean(input.clientSecret?.trim()),
		scopes,
		scopeSeparator,
		extraAuthorizeParams,
		allowedHosts,
		provider,
		appSlug: input.appSlug,
		platformAppSlug: platformApp?.slug ?? null,
		usePkce: usePkce ?? null,
		tokenExchangeStyle,
		...(platformApp || !input.liveConnectionGuard
			? {}
			: { liveConnectionGuard: input.liveConnectionGuard }),
		fetchImpl: input.fetchImpl,
	})
}

export async function pollIntegrationDeviceConnect(
	input: DeviceConnectPollInput,
): Promise<DeviceConnectPollResult> {
	const sessionId = input.sessionId.trim()
	if (!sessionId) {
		return {
			ok: false,
			status: 'invalid_session',
			error: 'Session id is required.',
			httpStatus: 400,
		}
	}
	const ownerId = input.request.org.id

	// Completion receipt: persist already succeeded; a lost response retries here.
	const existing = await loadDevicePendingSession({
		env: input.env,
		userId: ownerId,
		sessionId,
	})
	if (existing?.completion) return approvedReceipt(existing.completion)

	const polled = await pollDeviceAuthorization({
		env: input.env,
		userId: ownerId,
		sessionId,
		fetchImpl: input.fetchImpl,
		nowMs: input.nowMs,
	})
	if (!polled.ok || polled.status !== 'approved') {
		// Concurrent poll may have persisted and written a completion receipt
		// while this request was at the provider (e.g. expired_token race).
		const after = await loadDevicePendingSession({
			env: input.env,
			userId: ownerId,
			sessionId,
		})
		return after?.completion ? approvedReceipt(after.completion) : polled
	}

	const platformApp = polled.session.platformAppSlug
		? await getAvailablePlatformApp({
				env: input.env,
				slug: polled.session.platformAppSlug,
			})
		: null
	if (polled.session.platformAppSlug && !platformApp) {
		return {
			ok: false,
			status: 'persist_failed',
			error: 'Platform integration is not available.',
			httpStatus: 400,
		}
	}

	if (!platformApp) await input.authorizePersist?.(polled.session)
	let persisted: Awaited<ReturnType<typeof persistConnectOauthTokens>>
	try {
		persisted = await persistConnectOauthTokens({
			env: input.env,
			request: input.request,
			mcpUser: input.mcpUser,
			provider: polled.session.provider,
			appSlug: polled.session.appSlug,
			platformApp,
			tokenUrl: polled.session.tokenUrl,
			apiBaseUrl: polled.session.apiBaseUrl,
			authorizeUrl: polled.session.authorizeUrl,
			deviceAuthorizationUrl: polled.session.deviceAuthorizationUrl,
			flow: 'device',
			usePkce: polled.session.usePkce,
			clientId: polled.session.clientId,
			tokenExchangeStyle: polled.session.tokenExchangeStyle,
			allowedHosts: polled.session.allowedHosts,
			scopes: polled.session.scopes,
			scopeSeparator: polled.session.scopeSeparator,
			extraAuthorizeParams: polled.session.extraAuthorizeParams,
			tokenRecord: polled.tokenPayload,
			connectTarget: polled.session.connectTarget,
			// A secret read from the saved app at start may be stale after a rotation.
			clientSecret:
				polled.session.clientSecretFromInput === true
					? polled.clientSecret
					: null,
			liveConnectionGuard: polled.session.liveConnectionGuard,
		})
	} catch (error) {
		if (error instanceof IntegrationConnectConflictError) {
			// Retrying a stale approved grant must not replace the newer login.
			// Even a stale KV replica retains the original target snapshot.
			try {
				const latest = await loadDevicePendingSession({
					env: input.env,
					userId: ownerId,
					sessionId,
				})
				if (latest?.completion) return approvedReceipt(latest.completion)
				await consumeDevicePendingSession({
					env: input.env,
					userId: ownerId,
					sessionId,
				})
			} catch (cleanupError) {
				reportHandledError(
					'poll-integration-device-connect-discard-conflict',
					cleanupError,
				)
			}
			return {
				ok: false,
				status: 'invalid_session',
				error: error.message,
				httpStatus: 409,
			}
		}
		// Leave the approved session in KV so a retry poll can re-read tokens.
		return {
			ok: false,
			status: 'persist_failed',
			error:
				error instanceof Error
					? error.message
					: 'Unable to save OAuth connection.',
			httpStatus: 500,
		}
	}
	if (!persisted.ok) {
		// Leave the approved session in KV so a retry poll can re-read tokens.
		return {
			ok: false,
			status: 'persist_failed',
			error: persisted.error,
			httpStatus: persisted.status,
		}
	}
	const completion = {
		refreshTokenSaved: persisted.refreshTokenSaved,
		allowedHosts: persisted.allowedHosts,
		hostApprovalLinks: persisted.hostApprovalLinks,
		integrationName: persisted.integrationName,
		nextSteps: persisted.nextSteps,
	}
	// Receipt is best-effort: credentials are already saved.
	try {
		await completeDevicePendingSession({
			env: input.env,
			userId: ownerId,
			sessionId,
			completion,
		})
	} catch (error) {
		reportHandledError(
			'poll-integration-device-connect-store-completion',
			error,
		)
		// The caller already has the approved result.
	}
	return approvedReceipt(completion)
}
