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
import type { AuthorizedAppReuse } from './connection-sign-in.ts'
import {
	dispatchIntegrationAuthSucceededSubscriptionEvents,
	type IntegrationAuthConnection,
} from './package-subscriptions.ts'
import {
	deviceCompletionKey,
	deliverDeviceNotification,
	type DeviceNotification,
	readDeviceCompletion,
} from './device-completion.ts'
import { readIntegrationConnectTarget } from './repo.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import type { buildConnectOauthNextSteps } from '#worker/integrations/connect-oauth-next-steps.ts'
import {
	persistConnectOauthTokens,
	buildConnectionReceipt,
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
	authorizePersist?: (
		session: DevicePollSuccess['session'],
	) => Promise<AuthorizedAppReuse | void>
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

function hasStartingSnapshot(session: DevicePollSuccess['session']) {
	const target = session.connectTarget
	return (
		target === null ||
		(target !== undefined &&
			target.accountLabel !== undefined &&
			target.description !== undefined)
	)
}

async function discardSession(input: {
	env: Env
	userId: string
	sessionId: string
}): Promise<DevicePollFailure> {
	try {
		await consumeDevicePendingSession(input)
	} catch (error) {
		reportHandledError(
			'poll-integration-device-connect-discard-conflict',
			error,
		)
	}
	return {
		ok: false,
		status: 'invalid_session',
		httpStatus: 409,
		error: 'This connection changed while signing in. Please reopen it.',
	}
}

/** Only a still-current grant can announce success to its subscribers. */
async function notifyDeviceSignIn(
	input: DeviceConnectPollInput,
	session: DevicePollSuccess['session'],
	name: string,
	event: DeviceNotification,
) {
	const { env, request } = input
	const target = session.connectTarget
	const row = await env.APP_DB.prepare(
		`SELECT account_label, description, provider, connected_at, token_refreshed_at
		FROM user_integrations WHERE user_id=? AND name=?
			AND deleted_at IS NULL AND deleting_at IS NULL
			AND oauth_grant_version=? AND id=? AND platform_app_slug IS ?
			AND auth_failed_at IS NULL AND access_token_encrypted IS NOT NULL`,
	)
		.bind(
			request.org.id,
			name,
			(target?.grantVersion ?? 0) + 1,
			event.credentialId,
			session.platformAppSlug,
		)
		.first<
			Pick<
				IntegrationAuthConnection,
				| 'account_label'
				| 'description'
				| 'provider'
				| 'connected_at'
				| 'token_refreshed_at'
			>
		>()
	if (!row) return
	const { provider, ...metadata } = row
	await dispatchIntegrationAuthSucceededSubscriptionEvents({
		env,
		userId: request.org.id,
		orgSlug: request.org.slug ?? undefined,
		...event,
		source: 'oauth_connect',
		integration: {
			...metadata,
			name,
			lane: session.platformAppSlug ? 'platform' : 'user',
			provider: session.platformAppSlug ? provider : null,
			platform_app_slug: session.platformAppSlug,
			scopes: session.scopes,
		},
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
	const identity = { env: input.env, userId: ownerId, sessionId }
	// A session from before snapshot capture must restart. Never turn a
	// missing target into a fresh read at the time of approval.
	if (existing && !hasStartingSnapshot(existing))
		return discardSession(identity)
	const finish = async (completion: DeviceCompletionReceipt) => {
		try {
			await completeDevicePendingSession({ ...identity, completion })
		} catch (error) {
			reportHandledError(
				'poll-integration-device-connect-store-completion',
				error,
			)
		}
		return approvedReceipt(completion)
	}
	const key = await deviceCompletionKey(ownerId, sessionId)
	const recover = async (
		session: DevicePollSuccess['session'],
	): Promise<DeviceConnectPollResult | null> => {
		try {
			const outcome = await readDeviceCompletion(input.env.APP_DB, key)
			if (!outcome) return null
			const receipt = buildConnectionReceipt(session, outcome.refreshTokenSaved)
			const delivered = await deliverDeviceNotification(
				input.env.APP_DB,
				key,
				outcome,
				(event) =>
					notifyDeviceSignIn(input, session, receipt.integrationName, event),
			)
			if (!delivered)
				return {
					ok: true,
					status: 'authorization_pending',
					interval: 2,
					expiresIn: Math.max(
						1,
						Math.ceil((session.expiresAtMs - Date.now()) / 1000),
					),
				}
			return finish(receipt)
		} catch (error) {
			// The ledger or notification may be unavailable. Keep the sealed
			// approval until a poll can finish the same event.
			reportHandledError('poll-integration-device-connect-recover', error)
			return {
				ok: false,
				status: 'persist_failed',
				error: 'Unable to confirm the sign-in. Please retry.',
				httpStatus: 503,
			}
		}
	}
	// A cached approval can finish a pending notification without asking the
	// provider again or rewriting the connection.
	if (existing?.approvedTokenPayload) {
		const completed = await recover(existing)
		if (completed) return completed
	}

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
		if (after?.completion) return approvedReceipt(after.completion)
		if (!polled.ok && existing) return (await recover(existing)) ?? polled
		return polled
	}
	if (!hasStartingSnapshot(polled.session)) return discardSession(identity)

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

	const authorizedReuse = platformApp
		? undefined
		: await input.authorizePersist?.(polled.session)
	let persisted: Awaited<ReturnType<typeof persistConnectOauthTokens>>
	try {
		persisted = await persistConnectOauthTokens({
			authorizedReuse: authorizedReuse ?? undefined,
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
			deviceCompletionKey: key,
			// A secret read from the saved app at start may be stale after a rotation.
			clientSecret:
				polled.session.clientSecretFromInput === true
					? polled.clientSecret
					: null,
			liveConnectionGuard: polled.session.liveConnectionGuard,
		})
	} catch (error) {
		// A racing completion or a lost batch response can arrive here after
		// our own commit. Distinguish that case from an unrelated new grant.
		const completed = await recover(polled.session)
		if (completed) return completed
		if (error instanceof IntegrationConnectConflictError)
			return discardSession(identity)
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
	// The worker that received the batch response and a later poll both
	// complete exactly the same notification before discarding the approval.
	return (
		(await recover(polled.session)) ?? {
			ok: false,
			status: 'persist_failed',
			httpStatus: 503,
			error: 'Unable to confirm the sign-in. Please retry.',
		}
	)
}
