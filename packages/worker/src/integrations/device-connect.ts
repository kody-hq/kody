/**
 * Resolve + start / poll + persist for RFC 8628 device OAuth.
 *
 * Shared by `/account/secrets.json` (`device_start` / `device_poll`) and MCP
 * `integrationDeviceConnectStart` / `integrationDeviceConnectPoll`.
 */
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { normalizeAllowedHosts } from '#worker/secrets/allowed-hosts.ts'
import {
	assertScopesAllowedForPlatformApp,
	getAvailablePlatformApp,
} from '#worker/integrations/service.ts'
import { getPlatformOauthAppClientSecret } from '#worker/integrations/platform-apps.ts'
import type { buildConnectOauthNextSteps } from '#worker/integrations/connect-oauth-next-steps.ts'
import {
	persistConnectOauthTokens,
	resolveTokenEndpointClientSecret,
	type ConnectOauthHostApprovalLink,
} from '#worker/integrations/connect-oauth-persist.ts'
import {
	type DevicePollSuccess,
	completeDevicePendingSession,
	loadDevicePendingSession,
	pollDeviceAuthorization,
	startDeviceAuthorization,
	type DevicePollFailure,
	type DevicePollPending,
	type DeviceStartFailure,
	type DeviceStartSuccess,
} from '#worker/integrations/device-flow.ts'
import { resolveTokenExchangeStyle } from '#worker/integrations/oauth-token-exchange.ts'

export type DeviceConnectStartInput = {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
	provider: string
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
	authorizePersist?: (
		session: DevicePollSuccess['session'],
	) => Effect.Effect<void, unknown> | Promise<void>
}

export type DeviceConnectPollApproved = {
	ok: true
	status: 'approved'
	accessTokenSaved: true
	refreshTokenSaved: boolean
	allowedHosts: Array<string>
	hostApprovalLinks: Array<ConnectOauthHostApprovalLink>
	integrationName: string
	nextSteps: ReturnType<typeof buildConnectOauthNextSteps>
}

export type DeviceConnectPollResult =
	| DevicePollPending
	| DeviceConnectPollApproved
	| DevicePollFailure
	| { ok: false; status: 'persist_failed'; error: string; httpStatus: number }

export const startIntegrationDeviceConnect = Effect.fn(
	'integrations.device-connect.startIntegrationDeviceConnect',
)(function* (
	input: DeviceConnectStartInput,
): Effect.fn.Return<DeviceConnectStartResult, unknown> {
	const platformAppSlug = input.platformAppSlug?.trim() || null
	const platformApp = platformAppSlug
		? yield* getAvailablePlatformApp({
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
		const scopeCheck = yield* Effect.exit(
			Effect.try(() => assertScopesAllowedForPlatformApp(platformApp, scopes)),
		)
		if (Exit.isFailure(scopeCheck)) {
			const error = Cause.squash(scopeCheck.cause)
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

	const ownerId = ownerIdFromCaller({
		request: input.request,
		user: input.mcpUser,
	})
	let clientSecret: string | null = null
	if (platformApp) {
		clientSecret = yield* getPlatformOauthAppClientSecret({
			db: input.env.APP_DB,
			env: input.env,
			slug: platformApp.slug,
		})
	} else {
		clientSecret = yield* resolveTokenEndpointClientSecret({
			env: input.env,
			userId: ownerId,
			provider,
			clientId,
			tokenUrl,
			clientSecret: input.clientSecret,
			deviceAuthorizationUrl,
		})
	}

	return yield* startDeviceAuthorization({
		env: input.env,
		userId: ownerId,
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
		platformAppSlug: platformApp?.slug ?? null,
		usePkce: usePkce ?? null,
		tokenExchangeStyle: resolveTokenExchangeStyle({
			tokenUrl,
			tokenExchangeStyle: platformApp
				? platformApp.tokenExchangeStyle
				: (input.tokenExchangeStyle ?? null),
		}),
		...(platformApp || !input.liveConnectionGuard
			? {}
			: { liveConnectionGuard: input.liveConnectionGuard }),
		fetchImpl: input.fetchImpl,
	})
})

export const pollIntegrationDeviceConnect = Effect.fn(
	'integrations.device-connect.pollIntegrationDeviceConnect',
)(function* (
	input: DeviceConnectPollInput,
): Effect.fn.Return<DeviceConnectPollResult, unknown> {
	const sessionId = input.sessionId.trim()
	if (!sessionId) {
		return {
			ok: false,
			status: 'invalid_session',
			error: 'Session id is required.',
			httpStatus: 400,
		}
	}
	const ownerId = ownerIdFromCaller({
		request: input.request,
		user: input.mcpUser,
	})

	// Completion receipt: persist already succeeded; a lost response retries here.
	const existing = yield* loadDevicePendingSession({
		env: input.env,
		userId: ownerId,
		sessionId,
	})
	if (existing?.completion) {
		return {
			ok: true,
			status: 'approved',
			accessTokenSaved: true,
			refreshTokenSaved: existing.completion.refreshTokenSaved,
			allowedHosts: existing.completion.allowedHosts,
			hostApprovalLinks: existing.completion.hostApprovalLinks,
			integrationName: existing.completion.integrationName,
			nextSteps: existing.completion
				.nextSteps as DeviceConnectPollApproved['nextSteps'],
		}
	}

	const polled = yield* pollDeviceAuthorization({
		env: input.env,
		userId: ownerId,
		sessionId,
		fetchImpl: input.fetchImpl,
		nowMs: input.nowMs,
	})
	if (!polled.ok || polled.status !== 'approved') {
		// Concurrent poll may have persisted and written a completion receipt
		// while this request was at the provider (e.g. expired_token race).
		const after = yield* loadDevicePendingSession({
			env: input.env,
			userId: ownerId,
			sessionId,
		})
		if (after?.completion) {
			return {
				ok: true,
				status: 'approved',
				accessTokenSaved: true,
				refreshTokenSaved: after.completion.refreshTokenSaved,
				allowedHosts: after.completion.allowedHosts,
				hostApprovalLinks: after.completion.hostApprovalLinks,
				integrationName: after.completion.integrationName,
				nextSteps: after.completion
					.nextSteps as DeviceConnectPollApproved['nextSteps'],
			}
		}
		if (!polled.ok) return polled
		return polled
	}

	const platformApp = polled.session.platformAppSlug
		? yield* getAvailablePlatformApp({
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

	if (!platformApp && input.authorizePersist) {
		const authResult = input.authorizePersist(polled.session)
		if (Effect.isEffect(authResult)) {
			yield* authResult
		} else {
			// effect-migration: needs app/handlers/account-secrets.ts and mcp/capabilities/integrations/integration-device-connect-poll.ts:authorizePersist callers still return Promises
			yield* outbound('device-connect.authorizePersist', () => authResult, {
				timeout: Infinity,
			}).pipe(Effect.mapError(outboundCause))
		}
	}
	const persistedExit = yield* Effect.exit(
		persistConnectOauthTokens({
			env: input.env,
			request: input.request,
			mcpUser: input.mcpUser,
			provider: polled.session.provider,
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
			// A secret read from the saved app at start may be stale after a rotation.
			clientSecret:
				polled.session.clientSecretFromInput === false
					? null
					: polled.clientSecret,
			liveConnectionGuard: polled.session.liveConnectionGuard,
		}),
	)
	if (Exit.isFailure(persistedExit)) {
		const error = Cause.squash(persistedExit.cause)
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
	const persisted = persistedExit.value
	if (!persisted.ok) {
		// Leave the approved session in KV so a retry poll can re-read tokens.
		return {
			ok: false,
			status: 'persist_failed',
			error: persisted.error,
			httpStatus: persisted.status,
		}
	}
	const approved: DeviceConnectPollApproved = {
		ok: true,
		status: 'approved',
		accessTokenSaved: true,
		refreshTokenSaved: persisted.refreshTokenSaved,
		allowedHosts: persisted.allowedHosts,
		hostApprovalLinks: persisted.hostApprovalLinks,
		integrationName: persisted.integrationName,
		nextSteps: persisted.nextSteps,
	}
	// Receipt is best-effort: credentials are already saved.
	yield* completeDevicePendingSession({
		env: input.env,
		userId: ownerId,
		sessionId,
		completion: {
			refreshTokenSaved: approved.refreshTokenSaved,
			allowedHosts: approved.allowedHosts,
			hostApprovalLinks: approved.hostApprovalLinks,
			integrationName: approved.integrationName,
			nextSteps: approved.nextSteps,
		},
	}).pipe(
		// Ignore — caller already has the approved result.
		Effect.catch(() => Effect.void),
	)
	return approved
})
