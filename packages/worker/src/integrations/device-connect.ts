/**
 * Resolve + start / poll + persist for RFC 8628 device OAuth.
 *
 * Shared by `/account/secrets.json` (`device_start` / `device_poll`) and MCP
 * `integrationDeviceConnectStart` / `integrationDeviceConnectPoll`.
 */
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import { normalizeAllowedHosts } from '#worker/secrets/allowed-hosts.ts'
import {
	assertScopesAllowedForPlatformApp,
	getAvailablePlatformApp,
} from '#worker/integrations/service.ts'
import {
	getPlatformOauthAppClientSecret,
	type PlatformOauthApp,
} from '#worker/integrations/platform-apps.ts'
import { IntegrationConnectConflictError } from './credentials.ts'
import type { AuthorizedAppReuse } from './connection-sign-in.ts'
import { resumeDeviceNotification } from './device-notifications.ts'
import {
	deviceCompletionKey,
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
	waitUntil?: (promise: Promise<unknown>) => void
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

	if (!/[a-z0-9]/.test(canonicalIntegrationName(provider))) {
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
		clientSecret = await deviceClientSecret(input.env, platformApp)
		if (platformApp.hasClientSecret && !clientSecret)
			return {
				ok: false,
				status: 409,
				error: 'The application changed. Start device sign-in again.',
			}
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
		platformGrantPolicy: platformApp
			? await deviceGrantPolicy(platformApp)
			: undefined,
		usePkce: usePkce ?? null,
		tokenExchangeStyle,
		...(platformApp || !input.liveConnectionGuard
			? {}
			: { liveConnectionGuard: input.liveConnectionGuard }),
		fetchImpl: input.fetchImpl,
	})
}

// The transaction guards every revision. For device approval a label, help
// text or logo edit can safely retry with a fresh revision of the same client.
// Include new registration settings by default. No secrets enter this digest.
function deviceGrantPolicy(app: PlatformOauthApp) {
	const {
		label: _label,
		description: _description,
		logoKey: _logoKey,
		logoContentType: _logoContentType,
		registrationRevision: _revision,
		updatedAt: _updatedAt,
		...policy
	} = app
	return sha256Hex(canonicalJsonStringify(policy))
}

async function deviceClientSecret(env: Env, app: PlatformOauthApp) {
	if (!app.hasClientSecret) return null
	return getPlatformOauthAppClientSecret({
		db: env.APP_DB,
		env,
		slug: app.slug,
		expectedApp: app,
	})
}

async function matchesDeviceApproval(
	env: Env,
	approved: DevicePollSuccess,
	app: PlatformOauthApp,
) {
	const { session, clientSecret } = approved
	if (session.platformGrantPolicy !== undefined) {
		if ((await deviceGrantPolicy(app)) !== session.platformGrantPolicy)
			return false
	} else {
		// A device code issued before this release has no policy digest.
		// Check the client, endpoints and destinations saved in that sealed session.
		const hosts = normalizeAllowedHosts([
			...app.requiredHosts,
			...[
				app.apiBaseUrl,
				app.tokenUrl,
				app.deviceAuthorizationUrl,
				app.authorizeUrl,
			].map((url) => (url ? (safeParseHost(url) ?? '') : '')),
		])
		if (
			app.clientId !== session.clientId ||
			app.tokenUrl !== session.tokenUrl ||
			app.deviceAuthorizationUrl !== session.deviceAuthorizationUrl ||
			app.apiBaseUrl !== session.apiBaseUrl ||
			(app.authorizeUrl || null) !== session.authorizeUrl ||
			app.usePkce !== session.usePkce ||
			resolveTokenExchangeStyle(app) !== session.tokenExchangeStyle ||
			JSON.stringify(hosts.sort()) !==
				JSON.stringify([...session.allowedHosts].sort())
		)
			return false
	}
	return (
		app.hasClientSecret === Boolean(clientSecret) &&
		(await deviceClientSecret(env, app)) === clientSecret
	)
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

async function discardSession(
	input: {
		env: Env
		userId: string
		sessionId: string
	},
	error = 'This connection changed while signing in. Please reopen it.',
): Promise<DevicePollFailure> {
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
		error,
	}
}

const changedDeviceApp =
	'The app changed while signing in. Remove this approval at the provider before starting again.'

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

	const identity = { env: input.env, userId: ownerId, sessionId }
	const existing = await loadDevicePendingSession(identity)
	const key = await deviceCompletionKey(ownerId, sessionId)
	const confirm = async (receipt: DeviceCompletionReceipt) => {
		// A committed grant is final. A slow subscriber, a delivery lease or
		// a second poll must never put the user back on the provider clock.
		const notification = resumeDeviceNotification(input.env, key)
		if (input.waitUntil) {
			try {
				input.waitUntil(notification)
			} catch (error) {
				// The request context may already be closed. Maintenance can retry.
				reportHandledError('poll-integration-device-connect-schedule', error)
			}
		} else await notification
		return approvedReceipt(receipt)
	}
	if (existing?.completion) return confirm(existing.completion)
	if (existing && !hasStartingSnapshot(existing))
		return discardSession(identity)
	const finish = async (
		session: DevicePollSuccess['session'],
		refreshTokenSaved: boolean,
	) => {
		const completion = buildConnectionReceipt(session, refreshTokenSaved)
		try {
			await completeDevicePendingSession({ ...identity, completion, session })
		} catch (error) {
			reportHandledError(
				'poll-integration-device-connect-store-completion',
				error,
			)
		}
		return confirm(completion)
	}
	const recover = async (
		session: DevicePollSuccess['session'],
	): Promise<DeviceConnectPollResult | null> => {
		try {
			const outcome = await readDeviceCompletion(input.env.APP_DB, key)
			if (!outcome) return null
			return finish(session, outcome.refreshTokenSaved)
		} catch (error) {
			// The credential commit itself is still uncertain. Keep the sealed
			// approval until another poll can read its receipt.
			reportHandledError('poll-integration-device-connect-recover', error)
			return {
				ok: false,
				status: 'persist_failed',
				error: 'Unable to confirm the sign-in. Please retry.',
				httpStatus: 503,
			}
		}
	}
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
		if (after?.completion) return confirm(after.completion)
		if (!polled.ok && existing) return (await recover(existing)) ?? polled
		return polled
	}
	if (!hasStartingSnapshot(polled.session)) return discardSession(identity)

	const { platformAppSlug } = polled.session
	const selectedApp = () =>
		platformAppSlug
			? getAvailablePlatformApp({ env: input.env, slug: platformAppSlug })
			: null
	let platformApp = await selectedApp()
	if (
		platformAppSlug &&
		(!platformApp ||
			!(await matchesDeviceApproval(input.env, polled, platformApp)))
	) {
		return (
			(await recover(polled.session)) ??
			discardSession(identity, changedDeviceApp)
		)
	}

	for (let attempt = 0; ; attempt++) {
		const authorizedReuse = await input.authorizePersist?.(polled.session)
		let committedRefresh: boolean | undefined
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
				onDeviceCommitted: (saved) => {
					committedRefresh = saved
				},
				// A secret read from the saved app at start may be stale after a rotation.
				clientSecret:
					polled.session.clientSecretFromInput === true
						? polled.clientSecret
						: null,
				liveConnectionGuard: polled.session.liveConnectionGuard,
			})
		} catch (error) {
			// The write can succeed even if reading back the configuration fails.
			if (committedRefresh !== undefined)
				return finish(polled.session, committedRefresh)
			// A racing completion or a lost batch response can arrive here after
			// our own commit. Distinguish that case from an unrelated new grant.
			const completed = await recover(polled.session)
			if (completed) return completed
			if (error instanceof IntegrationConnectConflictError) {
				if (!platformApp) return discardSession(identity)
				const current = await selectedApp()
				if (
					!current ||
					!(await matchesDeviceApproval(input.env, polled, current))
				)
					return discardSession(identity, changedDeviceApp)
				if (
					current.registrationRevision === platformApp.registrationRevision &&
					current.updatedAt === platformApp.updatedAt
				)
					return discardSession(identity)
				const target = await readIntegrationConnectTarget({
					db: input.env.APP_DB,
					userId: ownerId,
					name: canonicalIntegrationName(polled.session.provider),
				})
				if (
					canonicalJsonStringify(target) !==
					canonicalJsonStringify(polled.session.connectTarget)
				)
					return discardSession(identity)
				// A display edit can race the final poll before code expiry. Retry
				// once locally with the same approval and fresh authorization checks.
				if (attempt === 0) {
					platformApp = current
					continue
				}
				return {
					ok: false,
					status: 'persist_failed',
					httpStatus: 503,
					error: 'The app was updated. Retry saving the existing approval.',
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
		return finish(polled.session, persisted.refreshTokenSaved)
	}
}
