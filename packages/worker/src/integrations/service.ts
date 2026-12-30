import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	needsServerExchange,
	requiresScopeSelection,
} from './platform-token-options.ts'
import { accountHost, routeRefusal } from './platform-api-route.ts'
import {
	temporaryListGrantStatements,
	type TemporaryChange,
} from '#worker/credentials/temporary-grants.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	type ConnectionSignIn,
	IntegrationConnectConflictError,
} from './connection-sign-in.ts'
import { compareRequestedAndGrantedScopes } from '#worker/integrations/granted-scopes.ts'
import { recordRecapEvent } from '#worker/usage/record-recap-event.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import { toIntegrationAuthFailureView } from '#universal/connection-trouble.ts'
import {
	canonicalIntegrationName,
	integrationConfigSchema,
	normalizeIntegrationAuthorization,
	normalizeIntegrationConfig,
	type IntegrationConfig,
} from '#mcp/capabilities/integrations/integration-shared.ts'
import { normalizeAllowedHosts } from '#worker/secrets/allowed-hosts.ts'
import {
	assertSafeDeviceAuthorizationUrl,
	assertSafeTokenUrl,
} from './device-flow.ts'
import {
	normalizeAllowedPackages,
	planPackageLock,
	type PackageLockOutcome,
} from '#worker/secrets/allowed-packages.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { stampFirstIntegration } from '#worker/identity/activation-stamps.ts'
import {
	allowedPackagesAuditChange,
	credentialAuditActions,
	recordCredentialAudit,
} from '#worker/credentials/credential-audit.ts'
import {
	integrationAuditChange,
	oauthAppAuditShape,
} from './connection-audit.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	getConnectablePlatformOauthApp,
	listDiscoverablePlatformOauthApps,
	type PlatformDeviceRegistration,
	type PlatformOauthApp,
} from './platform-apps.ts'
import {
	normalizeAuthFailureDetectionRule,
	serializeAuthFailureDetectionRule,
	type AuthFailureDetectionRule,
} from './auth-failure-detection.ts'
import {
	addPlatformIntegrationRequiredHosts,
	clearIntegrationRefreshToken,
	countConnectionsForApp,
	deleteIntegrationConnection,
	deleteOauthApp,
	findOauthAppByAppTuple,
	findOauthAppByClientCredentials,
	getJoinedIntegrationByName,
	getOauthAppBySlug,
	listJoinedIntegrationsForUser,
	listOauthAppsByProvider,
	listOauthAppsWithConnectionCounts,
	oauthClientSecretReentryMessage,
	updateIntegrationUsage,
	updateOauthAppClientCredentials,
	upsertIntegrationConnection,
	updateMemberIntegrationConnection,
	upsertOauthApp,
	type SignInApp,
} from './repo.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	disconnectIntegrationConnection,
	encryptUserOauthAppClientSecret,
} from './credentials.ts'
import { resolveTokenExchangeStyle } from './oauth-token-exchange.ts'
import { providerFromSlug } from './provider-from-slug.ts'
import {
	listPinnedConnectionsForOrg,
	wipePinnedConnections,
} from './pinned-connections.ts'
import {
	normalizeIntegrationUsageMode,
	type IntegrationUsageMode,
} from './usage-mode.ts'
import {
	deleteUserOauthAppLogoAsset,
	setUserOauthAppLogo,
} from './user-oauth-app-logo.ts'
import { scheduleUserOauthAppFaviconFill } from './user-oauth-app-favicon.ts'
import type {
	JoinedIntegration,
	UserIntegrationConnection,
	UserOauthApp,
	UserOauthAppWithConnectionCount,
} from './types.ts'

export type { IntegrationConfig, PlatformOauthApp }

type IntegrationWriteEnv = Pick<Env, 'APP_DB'> &
	Partial<
		Pick<
			Env,
			'COMMUNITY_ASSETS' | 'IMAGES' | 'SECRET_STORE_KEY' | 'RECAP_EVENTS'
		>
	>

type LogoWriteInput = {
	logoBase64?: string | null
	waitUntil?: (promise: Promise<unknown>) => void
}

/**
 * App-level OAuth config (no connection / token secret fields). Used by
 * connect-flow setup to persist a client id before token exchange.
 */
export type OauthAppConfigInput = {
	name: string
	tokenUrl: string
	apiBaseUrl?: string | null
	flow: IntegrationConfig['flow']
	usePkce?: boolean | null
	clientId: string
	tokenExchangeStyle?: IntegrationConfig['tokenExchangeStyle']
	deviceAuthorizationUrl?: string | null
	authorization?: {
		authorizeUrl: string
		scopes?: Array<string>
		scopeSeparator?: string | null
		extraAuthorizeParams?: Record<string, string>
	} | null
	authFailureDetection?: AuthFailureDetectionRule | null
}

type OauthAppWriteConfig = {
	name: string
	tokenUrl: string
	apiBaseUrl: string | null
	flow: IntegrationConfig['flow']
	usePkce?: boolean
	clientId: string
	tokenExchangeStyle?: NonNullable<IntegrationConfig['tokenExchangeStyle']>
	deviceAuthorizationUrl?: string | null
	authorization?: NonNullable<IntegrationConfig['authorization']>
	authFailureDetection?: AuthFailureDetectionRule | null
}

function toIntegrationConfig(
	app: UserOauthApp,
	connection: UserIntegrationConnection,
): IntegrationConfig {
	const authorization =
		app.authorizeUrl == null
			? null
			: {
					authorizeUrl: app.authorizeUrl,
					scopes: connection.scopes,
					scopeSeparator: app.scopeSeparator,
					extraAuthorizeParams: app.extraAuthorizeParams,
				}
	return normalizeIntegrationConfig({
		name: connection.name,
		tokenUrl: app.tokenUrl,
		apiBaseUrl: app.apiBaseUrl,
		flow: app.flow,
		usePkce: app.usePkce,
		clientId: app.clientId,
		requiredHosts: connection.requiredHosts,
		tokenExchangeStyle: app.tokenExchangeStyle,
		deviceAuthorizationUrl: app.deviceAuthorizationUrl,
		authorization,
		...(app.authFailureDetection
			? { authFailureDetection: app.authFailureDetection }
			: {}),
		...usageFields(connection),
	})
}

function toPlatformIntegrationConfig(
	app: PlatformOauthApp,
	connection: UserIntegrationConnection,
): IntegrationConfig {
	// The shared client secret never has a user-facing secret name; the
	// `platform` marker routes sandbox token refresh through the host-side
	// `integrationTokenRefresh` capability instead.
	const authorization = !app.authorizeUrl.trim()
		? null
		: {
				authorizeUrl: app.authorizeUrl,
				scopes: connection.scopes,
				scopeSeparator: app.scopeSeparator,
				extraAuthorizeParams: app.extraAuthorizeParams,
			}
	return {
		...normalizeIntegrationConfig({
			name: connection.name,
			tokenUrl: app.tokenUrl,
			apiBaseUrl: app.apiBaseUrl,
			flow: app.flow,
			usePkce: app.usePkce,
			clientId: app.clientId,
			requiredHosts: normalizeAllowedHosts([
				...connection.requiredHosts,
				...app.requiredHosts,
			]),
			tokenExchangeStyle: app.tokenExchangeStyle,
			deviceAuthorizationUrl: app.deviceAuthorizationUrl,
			authorization,
			...(app.authFailureDetection
				? { authFailureDetection: app.authFailureDetection }
				: {}),
			...usageFields(connection),
		}),
		platform: true,
	}
}

function usageFields(connection: UserIntegrationConnection) {
	if (connection.usageMode !== 'packages') return {}
	return {
		usageMode: 'packages' as const,
		allowedPackageIds: connection.allowedPackageIds,
	}
}

export function toJoinedIntegrationConfig(
	joined: JoinedIntegration,
): IntegrationConfig {
	const config = (() => {
		switch (joined.lane) {
			case 'user':
				return toIntegrationConfig(joined.app, joined.connection)
			case 'platform':
				return toPlatformIntegrationConfig(joined.app, joined.connection)
			default: {
				const exhaustiveCheck: never = joined
				throw new Error(
					`Unhandled integration lane: ${String(exhaustiveCheck)}`,
				)
			}
		}
	})()
	const granted = joined.connection.grantedScopes
	const withId = {
		...config,
		credentialId: joined.connection.credentialId,
		...(granted
			? {
					grantedScopes: {
						...granted,
						...compareRequestedAndGrantedScopes(
							joined.connection.scopes,
							granted.scopes,
						),
					},
				}
			: {}),
	}
	const snapshot = joined.connection.lastAuthFailure
	if (!snapshot) return withId
	return {
		...withId,
		lastAuthFailure: toIntegrationAuthFailureView({
			name: joined.connection.name,
			accountLabel: joined.connection.accountLabel,
			lane: joined.lane,
			reason: snapshot.reason,
			occurredAt: snapshot.occurredAt,
			providerError: snapshot.providerError,
			providerErrorDescription: snapshot.providerErrorDescription,
			httpStatus: snapshot.httpStatus,
			provider: joined.app.provider,
		}),
	}
}

export async function listIntegrations(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
}): Promise<Array<IntegrationConfig>> {
	const rows = await listJoinedIntegrations(input)
	return rows.map(toJoinedIntegrationConfig)
}

export async function listJoinedIntegrations(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
}): Promise<Array<JoinedIntegration>> {
	const joined = await listJoinedIntegrationsForUser({
		db: input.env.APP_DB,
		userId: input.userId,
	})
	return Promise.all(
		joined
			.filter(isLocallyManagedIntegration)
			.map((entry) =>
				refreshPlatformIntegrationRequiredHosts(input.env.APP_DB, entry),
			),
	)
}

function isLocallyManagedIntegration(joined: JoinedIntegration) {
	return (
		joined.lane === 'platform' || joined.app.userId === joined.connection.userId
	)
}

export async function getManagedJoinedIntegration(
	input: Parameters<typeof getJoinedIntegration>[0],
): Promise<JoinedIntegration | null> {
	const joined = await getJoinedIntegration(input)
	return joined && isLocallyManagedIntegration(joined) ? joined : null
}

export async function getIntegration(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	name: string
	managedOnly?: boolean
}): Promise<IntegrationConfig | null> {
	const joined = await getJoinedIntegration({
		env: input.env,
		userId: input.userId,
		name: input.name,
	})
	if (!joined || (input.managedOnly && !isLocallyManagedIntegration(joined))) {
		return null
	}
	return toJoinedIntegrationConfig(joined)
}

export async function getJoinedIntegration(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	name: string
	persistPlatformHosts?: boolean
}): Promise<JoinedIntegration | null> {
	const name = canonicalIntegrationName(input.name)
	if (!name) return null
	const joined = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	if (!joined) return null
	return refreshPlatformIntegrationRequiredHosts(
		input.persistPlatformHosts === false ? null : input.env.APP_DB,
		joined,
	)
}

async function refreshPlatformIntegrationRequiredHosts(
	db: D1Database | null,
	joined: JoinedIntegration,
): Promise<JoinedIntegration> {
	if (joined.lane === 'user' || joined.app.tokenOptions?.apiRoute) return joined
	const requiredHosts = normalizeAllowedHosts([
		...joined.connection.requiredHosts,
		...joined.app.requiredHosts,
	])
	if (
		requiredHosts.length === joined.connection.requiredHosts.length &&
		requiredHosts.every(
			(host, index) => host === joined.connection.requiredHosts[index],
		)
	) {
		return joined
	}
	if (db)
		await addPlatformIntegrationRequiredHosts({
			db,
			userId: joined.connection.userId,
			name: joined.connection.name,
			hosts: joined.app.requiredHosts,
		})
	return {
		...joined,
		connection: {
			...joined.connection,
			requiredHosts,
		},
	}
}

/**
 * Audits an OAuth connection save: created for a new connection, otherwise
 * a detail edit naming the fields that changed. Token writes audit
 * separately (`persistIntegrationTokens`).
 */
async function auditIntegrationUpsert(input: {
	db: D1Database
	audit: OrgAuditWriter | null
	orgId: string
	name: string
	before: UserIntegrationConnection | null
	/** The connection's OAuth app before the save, to catch app setting edits. */
	beforeApp?: JoinedIntegration['app'] | null
}) {
	if (!input.audit) return
	const joined = await getJoinedIntegrationByName({
		db: input.db,
		userId: input.orgId,
		name: input.name,
	})
	const after = joined?.connection
	if (!joined || !after) return
	const change = integrationAuditChange({
		orgId: input.orgId,
		before: input.before,
		after,
		configChanged:
			input.beforeApp !== undefined &&
			oauthAppAuditShape(input.beforeApp) !== oauthAppAuditShape(joined.app),
	})
	if (change) await recordCredentialAudit(input.audit, change)
}

type UpsertIntegrationInput = {
	env: IntegrationWriteEnv
	userId: string
	config: IntegrationConfig
	appSlug?: string | null
	connecting?: boolean
	signIn?: ConnectionSignIn
	/** A device-only client can request scopes without an authorize URL. */
	deviceScopes?: Array<string>
	clientSecret?: string | null
	description?: string | null
	accountLabel?: string | null
	audit: OrgAuditWriter | null
	/** Website saves: refuse to swap a live connection's app unconfirmed. */
	liveConnectionGuard?: LiveConnectionGuard
	authorizeAppWrite?: () => Promise<void>
} & LogoWriteInput

// Sign-ins only need the confirmed name. Settings editors need the saved configuration.
export function upsertIntegration(
	input: UpsertIntegrationInput & { signIn: ConnectionSignIn },
): Promise<Pick<IntegrationConfig, 'name'>>
export function upsertIntegration(
	input: UpsertIntegrationInput & { signIn?: undefined },
): Promise<IntegrationConfig>
export async function upsertIntegration(
	input: UpsertIntegrationInput,
): Promise<Pick<IntegrationConfig, 'name'>> {
	const parsed = integrationConfigSchema.parse(input.config)
	const config = normalizeIntegrationConfig(parsed)
	const now = new Date().toISOString()
	await assertLiveConnectionReplaceConfirmed({
		db: input.env.APP_DB,
		userId: input.userId,
		config: oauthAppWriteConfigFromIntegration(config),
		guard: input.liveConnectionGuard,
		appSlug: input.connecting ? input.appSlug : undefined,
	})
	const existing = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name: config.name,
	})
	assertLocallyManagedIntegration(existing)
	if (
		existing?.lane === 'platform' &&
		needsServerExchange(existing.app.tokenOptions)
	)
		throw new OauthConnectionNameTakenError(config.name)
	const appConfig = oauthAppWriteConfigFromIntegration(config)
	// A device-only app has no authorization URL to carry scopes through
	// integrationGet / integrationSave. Preserve them for the same client.
	const priorDeviceScopes =
		existing?.lane === 'user' &&
		existing.app.flow === 'device' &&
		existing.app.tokenUrl === config.tokenUrl &&
		existing.app.clientId === config.clientId &&
		existing.app.deviceAuthorizationUrl === config.deviceAuthorizationUrl
			? existing.connection.scopes
			: []
	const requestedScopes =
		config.authorization?.scopes ??
		(config.flow === 'device'
			? (input.deviceScopes ?? priorDeviceScopes)
					.map((scope) => scope.trim())
					.filter(Boolean)
			: [])
	const member =
		existing?.lane === 'user'
			? await input.env.APP_DB.prepare(
					`SELECT connected_by_user_id FROM user_integrations
				WHERE id = ? AND user_id = ? AND member_connection = 1 AND deleted_at IS NULL`,
				)
					.bind(existing.connection.credentialId, input.userId)
					.first<{ connected_by_user_id: string }>()
			: null
	if (member && existing?.lane === 'user') {
		const appFields = (saved: IntegrationConfig) => {
			const { authorization, ...fields } =
				oauthAppWriteConfigFromIntegration(saved)
			if (!authorization) return fields
			const { scopes: _scopes, ...appAuthorization } = authorization
			return { ...fields, authorization: appAuthorization }
		}
		if (
			!input.authorizeAppWrite ||
			input.signIn ||
			input.appSlug ||
			input.connecting ||
			input.clientSecret ||
			input.logoBase64 !== undefined ||
			JSON.stringify(appFields(config)) !==
				JSON.stringify(
					appFields(toIntegrationConfig(existing.app, existing.connection)),
				)
		) {
			throw new Error(
				'Edit the organization OAuth app separately. Nothing was changed.',
			)
		}
		await updateMemberIntegrationConnection({
			db: input.env.APP_DB,
			orgId: input.userId,
			credentialId: existing.connection.credentialId,
			name: config.name,
			creatorId: member.connected_by_user_id,
			appSlug: existing.app.slug,
			accountLabel:
				input.accountLabel === undefined
					? existing.connection.accountLabel
					: input.accountLabel?.trim() || null,
			description:
				input.description === undefined
					? existing.connection.description
					: (input.description?.trim() ?? ''),
			scopes: requestedScopes,
			requiredHosts: normalizeAllowedHosts(config.requiredHosts ?? []),
			now,
		})
		const saved = await getIntegration({
			env: input.env,
			userId: input.userId,
			name: config.name,
		})
		if (!saved)
			throw new Error(`Failed to update integration "${config.name}".`)
		await auditIntegrationUpsert({
			db: input.env.APP_DB,
			audit: input.audit,
			orgId: input.userId,
			name: config.name,
			before: existing.connection,
			beforeApp: existing.app,
		})
		return saved
	}
	const resetRefreshToken = Boolean(
		existing &&
		(existing.lane !== 'user' ||
			existing.app.tokenUrl !== config.tokenUrl ||
			existing.app.clientId !== config.clientId),
	)

	// Reuse is an authorization decision. Do not resolve it a second time
	// after the provider call or fall back to creating or editing an app.
	const reuse = input.signIn?.reuseApp
	if (
		reuse &&
		(input.clientSecret?.trim() ||
			input.logoBase64 !== undefined ||
			(input.appSlug && canonicalizeOauthAppSlug(input.appSlug) !== reuse.slug))
	)
		throw new IntegrationConnectConflictError()
	const { appSlug, signInApp } = reuse
		? { appSlug: reuse.slug, signInApp: { previous: reuse } }
		: await resolveOrCreateOauthApp({
				env: input.env,
				userId: input.userId,
				config: appConfig,
				deferAppWrite: Boolean(input.signIn),
				existingConnectionApp: existing?.lane === 'user' ? existing.app : null,
				appSlug: input.appSlug,
				connecting: input.connecting,
				clientSecret: input.clientSecret,
				resetRefreshToken,
				authorizeAppWrite: existing ? input.authorizeAppWrite : undefined,
			})

	// Repoint only after clearing the old app's refresh token. In-place app
	// edits instead clear it atomically with the app write.
	if (
		!input.signIn &&
		resetRefreshToken &&
		(existing?.lane !== 'user' || existing.app.slug !== appSlug)
	) {
		await clearIntegrationRefreshToken({
			db: input.env.APP_DB,
			userId: input.userId,
			name: config.name,
		})
	}
	await upsertIntegrationConnection({
		db: input.env.APP_DB,
		signIn: input.signIn,
		signInAudit: input.audit,
		signInApp,
		resetRefreshToken,
		row: {
			user_id: input.userId,
			name: config.name,
			app_slug: appSlug,
			platform_app_slug: null,
			account_label:
				input.accountLabel === undefined
					? (existing?.connection.accountLabel ?? null)
					: input.accountLabel?.trim() || null,
			description:
				input.description === undefined
					? (existing?.connection.description ?? '')
					: (input.description?.trim() ?? ''),
			scopes_json: JSON.stringify(requestedScopes),
			required_hosts_json: JSON.stringify(
				normalizeAllowedHosts(config.requiredHosts ?? []),
			),
			connected_at: existing?.connection.connectedAt ?? null,
			token_refreshed_at: existing?.connection.tokenRefreshedAt ?? null,
			created_at: existing?.connection.createdAt ?? now,
			updated_at: now,
		},
	})
	if (!existing) {
		if (input.audit?.actorUserId) {
			recordRecapEvent(input.env, {
				orgId: input.userId,
				actorUserId: input.audit.actorUserId,
				eventType: 'credential_connect',
				entityId: appSlug,
			})
		}
		await stampFirstIntegration(
			input.env.APP_DB,
			{ stableUserId: input.userId, at: now },
			input.env,
		)
	}

	if (
		!reuse &&
		existing &&
		existing.lane === 'user' &&
		existing.app.slug !== appSlug
	) {
		await cleanupReplacedOauthApp(input, existing.app.slug)
	}

	if (existing && input.logoBase64 !== undefined)
		await input.authorizeAppWrite?.()
	if (!reuse)
		await applyUserOauthAppLogoWrite({
			env: input.env,
			userId: input.userId,
			slug: appSlug,
			logoBase64: input.logoBase64,
			waitUntil: input.waitUntil,
		})

	if (input.signIn) return { name: config.name }
	const saved = await getIntegration({
		env: input.env,
		userId: input.userId,
		name: config.name,
	})
	if (!saved) {
		throw new Error(`Failed to upsert integration "${config.name}".`)
	}
	await auditIntegrationUpsert({
		db: input.env.APP_DB,
		audit: input.audit,
		orgId: input.userId,
		name: config.name,
		before: existing?.connection ?? null,
		beforeApp: existing?.app ?? null,
	})
	return saved
}

/**
 * Persist an OAuth app row (client id + endpoints) without creating a
 * connection. Used by the connect-oauth setup step so the client id survives
 * abandoning the flow before token exchange.
 *
 * Shares resolve/create rules with `upsertIntegration`'s app branch, including
 * full-tuple reuse and reclaiming a connectionless preferred slug when the
 * user re-runs setup with an edited client id.
 */
export async function upsertOauthAppWithoutConnection(
	input: {
		env: IntegrationWriteEnv
		userId: string
		config: OauthAppConfigInput
		appSlug?: string | null
		clientSecret?: string | null
		/** Website setup: refuse to swap a live connection's app unconfirmed. */
		liveConnectionGuard?: LiveConnectionGuard
	} & LogoWriteInput,
): Promise<UserOauthApp> {
	const config = normalizeOauthAppConfig(input.config)
	await assertLiveConnectionReplaceConfirmed({
		db: input.env.APP_DB,
		userId: input.userId,
		config,
		guard: input.liveConnectionGuard,
	})
	const { appSlug } = await resolveOrCreateOauthApp({
		env: input.env,
		userId: input.userId,
		config,
		existingConnectionApp: null,
		appSlug: input.appSlug,
		newApp: input.liveConnectionGuard?.newConnection,
		clientSecret: input.clientSecret,
	})
	await applyUserOauthAppLogoWrite({
		env: input.env,
		userId: input.userId,
		slug: appSlug,
		logoBase64: input.logoBase64,
		waitUntil: input.waitUntil,
	})
	const saved = await getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: appSlug,
	})
	if (!saved) {
		throw new Error(`Failed to persist OAuth app "${appSlug}".`)
	}
	return saved
}

export async function deleteIntegration(input: {
	env: IntegrationWriteEnv
	userId: string
	name: string
	audit: OrgAuditWriter | null
}): Promise<boolean> {
	const name = canonicalIntegrationName(input.name)
	if (!name) return false
	const existing = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	if (!existing || !isLocallyManagedIntegration(existing)) return false
	const { deleted, upstream } = await disconnectIntegrationConnection({
		env: input.env,
		existing,
	})
	if (!deleted) return false
	await recordCredentialAudit(input.audit, {
		orgId: input.userId,
		credential: {
			id: existing.connection.credentialId,
			kind: 'integration',
			name: existing.connection.name,
		},
		action: credentialAuditActions.deleted,
		details: {
			fields: [],
			...(upstream
				? {
						upstreamRevocation: upstream.outcome,
						upstreamStatus: upstream.status,
					}
				: {}),
		},
	})
	// Platform apps are operator-owned; deleting a built-in connection never
	// cleans up the shared app row.
	if (existing.lane === 'user') {
		await deleteOauthAppIfNoConnections({
			env: input.env,
			userId: input.userId,
			appSlug: existing.app.slug,
		})
	}
	return true
}

/**
 * Connect a user to a platform (built-in) OAuth app. Token secrets are the
 * user's own; only the app registration (client id + endpoints + shared
 * secret) is operator-owned.
 */
type UpsertPlatformIntegrationInput = {
	env: IntegrationWriteEnv
	userId: string
	platformAppSlug: string
	/** The server-selected registration from this sign-in. */
	browserApp?: PlatformOauthApp
	/** Selected only by the provider's response during the browser code exchange. */
	accountHost?: string | null
	deviceRegistration?: PlatformDeviceRegistration
	signIn?: ConnectionSignIn
	name?: string | null
	scopes: Array<string>
	accountLabel?: string | null
	description?: string | null
	audit: OrgAuditWriter | null
}

export function upsertPlatformIntegration(
	input: UpsertPlatformIntegrationInput & { signIn: ConnectionSignIn },
): Promise<Pick<IntegrationConfig, 'name'>>
export function upsertPlatformIntegration(
	input: UpsertPlatformIntegrationInput & { signIn?: undefined },
): Promise<IntegrationConfig>
export async function upsertPlatformIntegration(
	input: UpsertPlatformIntegrationInput,
): Promise<Pick<IntegrationConfig, 'name'>> {
	const selected = input.browserApp
	const device = input.deviceRegistration
	if (
		device &&
		(!input.signIn?.deviceCompletionKey ||
			device.app !== selected ||
			device.app.slug !== input.platformAppSlug ||
			device.app.visibility !== 'published')
	)
		throw new IntegrationConnectConflictError()
	// The device registration was read together with the approved client secret.
	// Its grant settings are checked again in the write, even across a new label.
	const app =
		device?.app ??
		(await getConnectablePlatformOauthApp({
			db: input.env.APP_DB,
			slug: input.platformAppSlug,
			connectOrgId: selected?.visibility === 'draft' ? input.userId : undefined,
		}))
	if (
		!app ||
		(selected &&
			(app.slug !== selected.slug ||
				app.visibility !== selected.visibility ||
				app.updatedAt !== selected.updatedAt ||
				app.registrationRevision !== selected.registrationRevision ||
				app.clientId !== selected.clientId ||
				app.preview?.expiresAt !== selected.preview?.expiresAt ||
				app.preview?.orgId !== selected.preview?.orgId))
	) {
		if (selected && input.signIn) throw new IntegrationConnectConflictError()
		throw new Error(
			`Platform integration "${input.platformAppSlug}" is not available.`,
		)
	}
	const name =
		canonicalIntegrationName(input.name?.trim() || app.slug) || app.slug
	const scopes = assertScopesAllowedForPlatformApp(app, input.scopes)
	const route = app.tokenOptions?.apiRoute
	let requiredHosts: Array<string>
	if (route) {
		requiredHosts = input.accountHost ? [input.accountHost] : []
		if (
			!input.signIn ||
			!selected ||
			device ||
			!accountHost(route, requiredHosts)
		)
			throw new McpCallerError(routeRefusal)
	} else {
		const tokenHost = safeParseHost(app.tokenUrl)
		requiredHosts = normalizeAllowedHosts([
			...app.requiredHosts,
			...(tokenHost ? [tokenHost] : []),
			...(app.apiBaseUrl ? [safeParseHost(app.apiBaseUrl) ?? ''] : []),
		])
	}

	const existing = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	assertLocallyManagedIntegration(existing)
	const resetRefreshToken = Boolean(
		existing &&
		(existing.lane !== 'platform' || existing.app.slug !== app.slug),
	)
	// Reusing the name would silently point existing packages at a different account host.
	if (
		route &&
		existing &&
		accountHost(route, existing.connection.requiredHosts) !== input.accountHost
	)
		throw new OauthConnectionNameTakenError(name)
	// Previews and server-verified grants may reconnect only their own registration.
	if (
		resetRefreshToken &&
		(app.visibility === 'draft' ||
			needsServerExchange(app.tokenOptions) ||
			(existing?.lane === 'platform' &&
				needsServerExchange(existing.app.tokenOptions)))
	)
		throw new OauthConnectionNameTakenError(name)
	if (!input.signIn && resetRefreshToken) {
		await clearIntegrationRefreshToken({
			db: input.env.APP_DB,
			userId: input.userId,
			name,
		})
	}
	const now = new Date().toISOString()
	await upsertIntegrationConnection({
		db: input.env.APP_DB,
		platformGuard: {
			until:
				app.visibility === 'draft' ? (app.preview?.expiresAt ?? null) : null,
			updatedAt: app.updatedAt,
			revision: app.registrationRevision ?? null,
			devicePolicy: device?.policy,
			verifiedGrant: needsServerExchange(app.tokenOptions),
		},
		signIn: input.signIn,
		signInAudit: input.audit,
		resetRefreshToken,
		row: {
			user_id: input.userId,
			name,
			app_slug: null,
			platform_app_slug: app.slug,
			account_label:
				input.accountLabel === undefined
					? (existing?.connection.accountLabel ?? null)
					: input.accountLabel?.trim() || null,
			description:
				input.description === undefined
					? (existing?.connection.description ?? '')
					: (input.description?.trim() ?? ''),
			scopes_json: JSON.stringify(scopes),
			required_hosts_json: JSON.stringify(requiredHosts),
			connected_at: now,
			token_refreshed_at: existing?.connection.tokenRefreshedAt ?? null,
			created_at: existing?.connection.createdAt ?? now,
			updated_at: now,
		},
	})
	if (!existing) {
		if (input.audit?.actorUserId) {
			recordRecapEvent(input.env, {
				orgId: input.userId,
				actorUserId: input.audit.actorUserId,
				eventType: 'credential_connect',
				entityId: input.platformAppSlug,
			})
		}
		await stampFirstIntegration(
			input.env.APP_DB,
			{ stableUserId: input.userId, at: now },
			input.env,
		)
	}

	// Converting an existing user-lane connection to the platform lane leaves
	// its old app row behind when it was the sole connection; clean it up the
	// same way a user-lane app switch does.
	if (existing?.lane === 'user') {
		await cleanupReplacedOauthApp(input, existing.app.slug)
	}

	if (input.signIn) return { name }
	const saved = await getIntegration({
		env: input.env,
		userId: input.userId,
		name,
	})
	if (!saved) {
		throw new Error(`Failed to save platform integration "${name}".`)
	}
	await auditIntegrationUpsert({
		db: input.env.APP_DB,
		audit: input.audit,
		orgId: input.userId,
		name,
		before: existing?.connection ?? null,
		beforeApp: existing?.app ?? null,
	})
	return saved
}

/**
 * The allowed-scope menu is a strict allowlist: an empty menu permits only
 * scope-less connections. Callers must run this before persisting anything
 * (including token secrets), so a rejected scope set leaves no state behind.
 * Returns the normalized requested scopes.
 */
export function assertScopesAllowedForPlatformApp(
	app: PlatformOauthApp,
	requestedScopes: Array<string>,
): Array<string> {
	const allowedScopes = new Set(app.allowedScopes)
	const scopes = Array.from(
		new Set(requestedScopes.map((scope) => scope.trim()).filter(Boolean)),
	)
	if (!scopes.length && requiresScopeSelection(app.tokenOptions)) {
		throw new McpCallerError(
			'Choose at least one permission to connect this account.',
		)
	}
	const disallowed = scopes.filter((scope) => !allowedScopes.has(scope))
	if (disallowed.length > 0) {
		throw new Error(
			`Scopes not allowed for platform integration "${app.slug}": ${disallowed.join(', ')}.`,
		)
	}
	return scopes
}

/**
 * Platform apps users may discover and newly connect: enabled + published.
 * Draft apps keep serving existing connections (refresh, fetch) but never
 * appear here.
 */
export async function listAvailablePlatformApps(input: {
	env: Pick<Env, 'APP_DB'>
}): Promise<Array<PlatformOauthApp>> {
	return listDiscoverablePlatformOauthApps({ db: input.env.APP_DB })
}

export async function getAvailablePlatformApp(input: {
	env: Pick<Env, 'APP_DB'>
	slug: string
	/** Explicit browser connections only. Never infer this from a URL. */
	connectOrgId?: string
}): Promise<PlatformOauthApp | null> {
	return getConnectablePlatformOauthApp({
		db: input.env.APP_DB,
		slug: input.slug,
		connectOrgId: input.connectOrgId,
	})
}

async function cleanupReplacedOauthApp(
	input: Pick<UpsertIntegrationInput, 'env' | 'userId' | 'signIn'>,
	appSlug: string,
) {
	try {
		await deleteOauthAppIfNoConnections({
			env: input.env,
			userId: input.userId,
			appSlug,
		})
	} catch (error) {
		// A sign-in has already committed the new connection, tokens and audits.
		// Settings edits and explicit removals still report cleanup failures.
		if (!input.signIn) throw error
		reportHandledError('connect-oauth-cleanup-previous-app', error)
	}
}

async function deleteOauthAppIfNoConnections(input: {
	env: IntegrationWriteEnv
	userId: string
	appSlug: string
}): Promise<void> {
	const remaining = await countConnectionsForApp({
		db: input.env.APP_DB,
		userId: input.userId,
		appSlug: input.appSlug,
	})
	if (remaining !== 0) return
	const existing = await getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: input.appSlug,
	})
	const deleted = await deleteOauthApp({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: input.appSlug,
	})
	if (!deleted || !existing) return
	if (input.env.COMMUNITY_ASSETS) {
		await deleteUserOauthAppLogoAsset({
			db: input.env.APP_DB,
			env: { COMMUNITY_ASSETS: input.env.COMMUNITY_ASSETS },
			logoKey: existing.logoKey ?? null,
		})
	}
}

export async function listOauthApps(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
}): Promise<Array<UserOauthAppWithConnectionCount>> {
	return listOauthAppsWithConnectionCounts({
		db: input.env.APP_DB,
		userId: input.userId,
	})
}

export async function getOauthApp(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	slug: string
}): Promise<UserOauthApp | null> {
	const slug = canonicalizeOauthAppSlug(input.slug)
	if (!slug) return null
	return getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
	})
}

/**
 * App-level fields the connect-flow setup UI can prefill. Exact slug / sole
 * family member returns every field from that app. Multi-app family fallback
 * fills each field only when every candidate agrees; disagreed fields are
 * null so the UI does not invent a secret name or endpoint.
 */
export type OauthAppSetupPrefill = {
	userId: string
	slug: string | null
	provider: string
	label: string | null
	clientId: string | null
	hasClientSecret: boolean | null
	tokenUrl: string | null
	authorizeUrl: string | null
	deviceAuthorizationUrl: string | null
	apiBaseUrl: string | null
	flow: UserOauthApp['flow'] | null
	usePkce: boolean | null
	tokenExchangeStyle: UserOauthApp['tokenExchangeStyle']
	scopeSeparator: string | null
	extraAuthorizeParams: Record<string, string> | null
	logoKey: string | null
	logoSource: UserOauthApp['logoSource']
	createdAt: string
	updatedAt: string
}

/**
 * Resolve an OAuth app for connect-flow setup when there is no connection
 * named `name` yet. Exact slug match first; otherwise the provider family
 * derived via `providerFromSlug` (e.g. `google-calendar` → `google`).
 *
 * Family fallback merges field-by-field: a field is prefilled only when every
 * candidate agrees on it (e.g. shared `clientId` with differing endpoints
 * still prefills the client id and leaves disagreed fields empty).
 */
export async function findOauthAppForProviderSetup(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	name: string
}): Promise<OauthAppSetupPrefill | null> {
	const slug = canonicalizeOauthAppSlug(input.name)
	if (!slug) return null

	const exact = await getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
	})
	if (exact) return oauthAppToSetupPrefill(exact)

	const family = providerFromSlug(slug)
	const candidates = await listOauthAppsByProvider({
		db: input.env.APP_DB,
		userId: input.userId,
		provider: family,
	})
	if (candidates.length === 0) return null
	if (candidates.length === 1) {
		const sole = candidates[0]
		return sole ? oauthAppToSetupPrefill(sole) : null
	}

	const merged = mergeOauthAppFamilyPrefill({
		userId: input.userId,
		family,
		candidates,
	})
	return setupPrefillHasAgreedField(merged) ? merged : null
}

export function oauthAppToSetupPrefill(
	app: UserOauthApp,
): OauthAppSetupPrefill {
	return {
		userId: app.userId,
		slug: app.slug,
		provider: app.provider,
		label: app.label,
		clientId: app.clientId,
		hasClientSecret: app.hasClientSecret,
		tokenUrl: app.tokenUrl,
		authorizeUrl: app.authorizeUrl,
		deviceAuthorizationUrl: app.deviceAuthorizationUrl,
		apiBaseUrl: app.apiBaseUrl,
		flow: app.flow,
		usePkce: app.usePkce,
		tokenExchangeStyle: app.tokenExchangeStyle,
		scopeSeparator: app.scopeSeparator,
		extraAuthorizeParams: app.extraAuthorizeParams,
		logoKey: app.logoKey ?? null,
		logoSource: app.logoSource ?? null,
		createdAt: app.createdAt,
		updatedAt: app.updatedAt,
	}
}

function mergeOauthAppFamilyPrefill(input: {
	userId: string
	family: string
	candidates: Array<UserOauthApp>
}): OauthAppSetupPrefill {
	const { candidates, family, userId } = input
	const first = candidates[0]
	if (!first) {
		throw new Error(
			'mergeOauthAppFamilyPrefill requires at least one candidate.',
		)
	}
	return {
		userId,
		slug: null,
		provider: family,
		label: null,
		clientId: agreedSetupValue(candidates.map((app) => app.clientId)),
		hasClientSecret: null,
		tokenUrl: agreedSetupValue(candidates.map((app) => app.tokenUrl)),
		authorizeUrl: agreedSetupValue(candidates.map((app) => app.authorizeUrl)),
		deviceAuthorizationUrl: agreedSetupValue(
			candidates.map((app) => app.deviceAuthorizationUrl),
		),
		apiBaseUrl: agreedSetupValue(candidates.map((app) => app.apiBaseUrl)),
		flow: agreedSetupValue(candidates.map((app) => app.flow)),
		usePkce: agreedSetupValue(candidates.map((app) => app.usePkce)),
		tokenExchangeStyle: agreedSetupValue(
			candidates.map((app) => app.tokenExchangeStyle),
		),
		scopeSeparator: agreedSetupValue(
			candidates.map((app) => app.scopeSeparator),
		),
		extraAuthorizeParams: agreedSetupValue(
			candidates.map((app) => app.extraAuthorizeParams),
			sameExtraAuthorizeParams,
		),
		logoKey: null,
		logoSource: null,
		createdAt: first.createdAt,
		updatedAt: first.updatedAt,
	}
}

function agreedSetupValue<T>(
	values: Array<T>,
	equal: (left: T, right: T) => boolean = Object.is,
): T | null {
	const first = values[0]
	if (first === undefined) return null
	return values.every((value) => equal(value, first)) ? first : null
}

function sameExtraAuthorizeParams(
	left: Record<string, string>,
	right: Record<string, string>,
) {
	return JSON.stringify(left) === JSON.stringify(right)
}

function setupPrefillHasAgreedField(prefill: OauthAppSetupPrefill) {
	return Boolean(
		prefill.clientId ||
		prefill.hasClientSecret ||
		prefill.tokenUrl ||
		prefill.authorizeUrl ||
		prefill.deviceAuthorizationUrl ||
		prefill.apiBaseUrl ||
		prefill.flow ||
		typeof prefill.usePkce === 'boolean' ||
		prefill.tokenExchangeStyle ||
		prefill.scopeSeparator ||
		(prefill.extraAuthorizeParams &&
			Object.keys(prefill.extraAuthorizeParams).length > 0),
	)
}

export async function rotateOauthAppClientCredentials(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	slug: string
	clientId: string
	clientSecretEncrypted?: string
}): Promise<UserOauthApp> {
	const slug = canonicalizeOauthAppSlug(input.slug)
	const clientId = input.clientId.trim()
	if (!slug) throw new Error('OAuth app slug is required.')
	if (!clientId) throw new Error('Client id is required.')

	const existing = await getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
	})
	if (!existing) {
		throw new McpCallerError(`OAuth app "${slug}" was not found for this user.`)
	}

	const conflicting = await findOauthAppByClientCredentials({
		db: input.env.APP_DB,
		userId: input.userId,
		clientId,
	})
	if (conflicting && conflicting.slug !== slug) {
		throw new Error(
			`Another OAuth app ("${conflicting.slug}") already uses these client credentials.`,
		)
	}

	const updated = await updateOauthAppClientCredentials({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
		clientId,
		...(input.clientSecretEncrypted
			? { clientSecretEncrypted: input.clientSecretEncrypted }
			: {}),
	})
	if (!updated) {
		throw new Error(`Failed to rotate credentials for OAuth app "${slug}".`)
	}
	const app = await getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
	})
	if (!app) {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- reads back a row this request just wrote, so a miss is a server failure
		throw new Error(`OAuth app "${slug}" was not found after rotation.`)
	}
	return app
}

export async function deleteOauthAppWithConnections(input: {
	env: IntegrationWriteEnv
	userId: string
	slug: string
	audit: OrgAuditWriter | null
}): Promise<{ deleted: boolean; connectionNames: Array<string> }> {
	const slug = canonicalizeOauthAppSlug(input.slug)
	if (!slug) return { deleted: false, connectionNames: [] }
	const existing = await getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
	})
	if (!existing) return { deleted: false, connectionNames: [] }

	const joined = await listJoinedIntegrationsForUser({
		db: input.env.APP_DB,
		userId: input.userId,
		excludeMemberConnections: true,
	})
	const connectionNames: Array<string> = []
	for (const entry of joined) {
		if (
			entry.lane !== 'user' ||
			entry.app.slug !== existing.slug ||
			entry.app.userId !== input.userId
		) {
			continue
		}
		const deleted = await deleteIntegrationConnection({
			db: input.env.APP_DB,
			userId: input.userId,
			name: entry.connection.name,
		})
		if (!deleted) continue
		connectionNames.push(entry.connection.name)
		await recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: {
				id: entry.connection.credentialId,
				kind: 'integration',
				name: entry.connection.name,
			},
			action: credentialAuditActions.deleted,
			details: { fields: [] },
		})
	}

	// Members' personal connections pinned to this app stop with it.
	const pinnedConnections = await listPinnedConnectionsForOrg({
		db: input.env.APP_DB,
		pinnedOrgId: ownerIdFromStored(input.userId),
		appSlug: existing.slug,
	})
	if (pinnedConnections.length > 0) {
		await wipePinnedConnections({
			env: {
				APP_DB: input.env.APP_DB,
				SECRET_STORE_KEY: input.env.SECRET_STORE_KEY,
			},
			connections: pinnedConnections,
			reason: 'app_deleted',
			audit: input.audit,
		})
	}
	const deleted = await deleteOauthApp({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: existing.slug,
	})
	if (deleted && input.env.COMMUNITY_ASSETS) {
		await deleteUserOauthAppLogoAsset({
			db: input.env.APP_DB,
			env: { COMMUNITY_ASSETS: input.env.COMMUNITY_ASSETS },
			logoKey: existing.logoKey ?? null,
		})
	}
	return { deleted, connectionNames }
}

export async function deleteOauthAppIfUnused(input: {
	env: IntegrationWriteEnv
	userId: string
	slug: string
}): Promise<boolean> {
	const slug = canonicalizeOauthAppSlug(input.slug)
	if (!slug) return false
	const existing = await getOauthAppBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
	})
	if (!existing) return false
	const connectionCount = await countConnectionsForApp({
		db: input.env.APP_DB,
		userId: input.userId,
		appSlug: existing.slug,
	})
	if (connectionCount > 0) {
		throw new Error(
			`OAuth app "${slug}" still has ${connectionCount} connection${connectionCount === 1 ? '' : 's'}.`,
		)
	}
	const deleted = await deleteOauthApp({
		db: input.env.APP_DB,
		userId: input.userId,
		slug,
	})
	if (deleted && input.env.COMMUNITY_ASSETS) {
		await deleteUserOauthAppLogoAsset({
			db: input.env.APP_DB,
			env: { COMMUNITY_ASSETS: input.env.COMMUNITY_ASSETS },
			logoKey: existing.logoKey ?? null,
		})
	}
	return deleted
}

async function applyUserOauthAppLogoWrite(input: {
	env: IntegrationWriteEnv
	userId: string
	slug: string
	logoBase64?: string | null
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	if (!input.env.COMMUNITY_ASSETS || !input.env.IMAGES) return
	const env = {
		APP_DB: input.env.APP_DB,
		COMMUNITY_ASSETS: input.env.COMMUNITY_ASSETS,
		IMAGES: input.env.IMAGES,
	}
	if (input.logoBase64 !== undefined) {
		await setUserOauthAppLogo({
			db: input.env.APP_DB,
			env,
			userId: input.userId,
			slug: input.slug,
			sourceBytes:
				input.logoBase64 === null ? null : base64ToBytes(input.logoBase64),
			source: 'upload',
		})
	}
	await scheduleUserOauthAppFaviconFill({
		db: input.env.APP_DB,
		env,
		userId: input.userId,
		slug: input.slug,
		waitUntil: input.waitUntil,
	})
}

function canonicalizeOauthAppSlug(slug: string) {
	return canonicalIntegrationName(slug.trim())
}

function oauthAppWriteConfigFromIntegration(
	config: IntegrationConfig,
): OauthAppWriteConfig {
	return {
		name: config.name,
		tokenUrl: config.tokenUrl,
		apiBaseUrl: config.apiBaseUrl ?? null,
		flow: config.flow,
		...(typeof config.usePkce === 'boolean' ? { usePkce: config.usePkce } : {}),
		clientId: config.clientId,
		...(config.tokenExchangeStyle
			? { tokenExchangeStyle: config.tokenExchangeStyle }
			: {}),
		...(config.deviceAuthorizationUrl
			? { deviceAuthorizationUrl: config.deviceAuthorizationUrl }
			: {}),
		...(config.authorization ? { authorization: config.authorization } : {}),
		...(config.authFailureDetection !== undefined
			? { authFailureDetection: config.authFailureDetection }
			: {}),
	}
}

function normalizeOauthAppConfig(
	value: OauthAppConfigInput,
): OauthAppWriteConfig {
	const preferredSlug = canonicalIntegrationName(value.name)
	if (!preferredSlug) {
		throw new Error('Provider must contain letters or numbers.')
	}
	const clientId = value.clientId.trim()
	if (!clientId) {
		throw new Error('Client ID is required.')
	}
	const tokenUrl = value.tokenUrl.trim()
	if (!tokenUrl) {
		throw new Error('Token URL is required.')
	}
	const tokenUrlError = assertSafeTokenUrl(tokenUrl)
	if (tokenUrlError) {
		throw new Error(tokenUrlError)
	}
	const authorization = value.authorization
		? normalizeIntegrationAuthorization({
				authorizeUrl: value.authorization.authorizeUrl,
				scopes: value.authorization.scopes ?? [],
				scopeSeparator: value.authorization.scopeSeparator ?? null,
				extraAuthorizeParams: value.authorization.extraAuthorizeParams ?? {},
			})
		: null
	// Store usePkce only when it differs from the flow default so tuple
	// matching stays aligned with normalizeIntegrationConfig / migration.
	// Device flow has no PKCE.
	const usePkce =
		value.flow === 'device'
			? null
			: typeof value.usePkce === 'boolean' &&
				  value.usePkce !== (value.flow === 'pkce')
				? value.usePkce
				: null
	const tokenExchangeStyle = value.tokenExchangeStyle ?? null
	const deviceAuthorizationUrl = value.deviceAuthorizationUrl?.trim() || null
	if (value.flow === 'device' || deviceAuthorizationUrl) {
		const deviceUrlError = assertSafeDeviceAuthorizationUrl(
			deviceAuthorizationUrl ?? '',
		)
		if (deviceUrlError) {
			throw new Error(deviceUrlError)
		}
	}
	const authFailureDetection =
		value.authFailureDetection === undefined
			? undefined
			: normalizeAuthFailureDetectionRule(value.authFailureDetection)
	return {
		name: preferredSlug,
		tokenUrl,
		apiBaseUrl: value.apiBaseUrl?.trim() || null,
		flow: value.flow,
		...(usePkce == null ? {} : { usePkce }),
		clientId,
		...(tokenExchangeStyle ? { tokenExchangeStyle } : {}),
		...(deviceAuthorizationUrl ? { deviceAuthorizationUrl } : {}),
		...(authorization ? { authorization } : {}),
		...(authFailureDetection !== undefined ? { authFailureDetection } : {}),
	}
}

/**
 * Resolve or create the OAuth app row for this config. Shared by
 * `upsertIntegration` (then attaches a connection) and
 * `upsertOauthAppWithoutConnection` (setup with zero connections).
 */
/**
 * The saved app a connect would reuse unchanged, or null
 * when saving this config would create or rewrite an app row in the org.
 * Invalid configs return null, so callers fail closed.
 */
export async function findOauthAppReusedByConfig(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	config: OauthAppConfigInput
	appSlug?: string | null
	preferredSlug?: string
}): Promise<UserOauthApp | null> {
	let config: OauthAppWriteConfig
	try {
		config = normalizeOauthAppConfig(input.config)
	} catch {
		return null
	}
	return await findOauthAppMatchingConfig({
		db: input.env.APP_DB,
		userId: input.userId,
		config,
		appSlug: input.appSlug,
		preferredSlug: input.preferredSlug,
	})
}

async function findOauthAppMatchingConfig(input: {
	db: D1Database
	userId: string
	config: OauthAppWriteConfig
	appSlug?: string | null
	preferredSlug?: string
}) {
	const now = new Date().toISOString()
	const appTupleFields = buildOauthAppRow({
		userId: input.userId,
		slug: input.config.name,
		config: input.config,
		label: null,
		createdAt: now,
		updatedAt: now,
	})
	if (input.appSlug) {
		const app = await getOauthAppBySlug({
			db: input.db,
			userId: input.userId,
			slug: canonicalizeOauthAppSlug(input.appSlug),
		})
		return app && !oauthClientSecretBindingChanged(app, appTupleFields)
			? app
			: null
	}
	return await findOauthAppByAppTuple({
		db: input.db,
		userId: input.userId,
		preferredSlug: input.preferredSlug,
		clientId: appTupleFields.client_id,
		tokenUrl: appTupleFields.token_url,
		authorizeUrl: appTupleFields.authorize_url,
		deviceAuthorizationUrl: appTupleFields.device_authorization_url,
		apiBaseUrl: appTupleFields.api_base_url,
		flow: appTupleFields.flow,
		usePkce: appTupleFields.use_pkce,
		tokenExchangeStyle: appTupleFields.token_exchange_style,
		scopeSeparator: appTupleFields.scope_separator,
		extraAuthorizeParamsJson: appTupleFields.extra_authorize_params_json,
		authFailureDetectionJson:
			input.config.authFailureDetection === undefined
				? undefined
				: appTupleFields.auth_failure_detection_json,
	})
}

async function resolveOrCreateOauthApp(input: {
	env: IntegrationWriteEnv
	userId: string
	config: OauthAppWriteConfig
	existingConnectionApp: UserOauthApp | null
	appSlug?: string | null
	connecting?: boolean
	newApp?: boolean
	clientSecret?: string | null
	resetRefreshToken?: boolean
	deferAppWrite?: boolean
	authorizeAppWrite?: (() => Promise<void>) | undefined
}): Promise<{ appSlug: string; signInApp?: SignInApp }> {
	const db = input.env.APP_DB
	const now = new Date().toISOString()
	const clientSecret = input.clientSecret?.trim()
	const buildRow = (slug: string, app?: UserOauthApp) =>
		buildOauthAppRow({
			userId: input.userId,
			slug,
			config: input.config,
			existingAuthFailureDetection: app?.authFailureDetection,
			label: app?.label ?? null,
			createdAt: app?.createdAt ?? now,
			updatedAt: now,
		})
	const save = async (slug: string, app?: UserOauthApp, reuse = false) => {
		await input.authorizeAppWrite?.()
		const key = input.env.SECRET_STORE_KEY
		if (clientSecret && !key) throw new Error('Secret storage is unavailable.')
		const clientSecretEncrypted =
			clientSecret && key
				? await encryptUserOauthAppClientSecret({
						env: { SECRET_STORE_KEY: key },
						userId: ownerIdFromStored(input.userId),
						slug,
						value: clientSecret,
					})
				: undefined
		const row = buildRow(slug, app)
		if (reuse && app) {
			row.provider = app.provider
			row.api_base_url = app.apiBaseUrl
			row.flow = app.flow
			row.use_pkce = app.usePkce == null ? null : Number(app.usePkce)
			row.token_exchange_style = app.tokenExchangeStyle
			row.scope_separator = app.scopeSeparator
			row.extra_authorize_params_json = JSON.stringify(app.extraAuthorizeParams)
			row.auth_failure_detection_json = serializeAuthFailureDetectionRule(
				app.authFailureDetection,
			)
		}
		if (input.deferAppWrite) {
			return {
				appSlug: slug,
				signInApp: {
					previous: app ?? null,
					write: { row, clientSecretEncrypted },
					requireUnshared: Boolean(app && !reuse),
				},
			}
		}
		await upsertOauthApp({
			db,
			row,
			clientSecretEncrypted,
			clearRefreshTokenFor:
				input.resetRefreshToken && slug === input.existingConnectionApp?.slug
					? input.config.name
					: undefined,
		})
		return { appSlug: slug }
	}
	const create = async () =>
		save(
			await allocateAppSlug({
				db,
				userId: input.userId,
				preferredSlug: input.config.name,
			}),
		)
	if (input.appSlug && !input.connecting) {
		const app = await getOauthAppBySlug({
			db,
			userId: input.userId,
			slug: canonicalizeOauthAppSlug(input.appSlug),
		})
		if (!app)
			throw new Error(
				'The selected OAuth app no longer exists. Nothing was changed.',
			)
		if (
			oauthClientSecretBindingChanged(app, buildRow(app.slug, app)) &&
			(await countConnectionsForApp({
				db,
				userId: input.userId,
				appSlug: app.slug,
			})) > 0
		) {
			if (
				!clientSecret &&
				(app.hasClientSecret || input.config.flow === 'confidential')
			)
				throw new Error(oauthClientSecretReentryMessage)
			return create()
		}
		return save(app.slug, app)
	}
	if (input.newApp) return create()

	const match = (appSlug?: string | null) =>
		findOauthAppMatchingConfig({
			db,
			userId: input.userId,
			config: input.config,
			appSlug,
			preferredSlug: input.existingConnectionApp?.slug,
		})
	const selectedSlug =
		input.appSlug ||
		(input.connecting ? input.existingConnectionApp?.slug : null)
	const selected = selectedSlug ? await match(selectedSlug) : null
	const matchedApp = selected ?? (input.appSlug ? null : await match())
	const needsSecretForRematch = (app: UserOauthApp) =>
		!input.appSlug &&
		input.existingConnectionApp?.hasClientSecret &&
		!clientSecret &&
		!app.hasClientSecret
	const separateAppSecretMessage =
		'Re-enter the client secret to create a separate OAuth app. Nothing was changed.'

	if (matchedApp && !needsSecretForRematch(matchedApp)) {
		// Only explicit secret replacement writes the matching app. Preserve
		// its existing client settings even when adding an account under an alias.
		if (clientSecret) return save(matchedApp.slug, matchedApp, true)
		return {
			appSlug: matchedApp.slug,
			signInApp: input.deferAppWrite ? { previous: matchedApp } : undefined,
		}
	}
	if (input.appSlug) {
		throw new Error(
			'The selected OAuth app no longer matches this configuration. Restart the connection from setup. Nothing was changed.',
		)
	}

	const preferred = await getOauthAppBySlug({
		db,
		userId: input.userId,
		slug: input.config.name,
	})
	const current = input.existingConnectionApp ?? preferred

	if (
		current?.hasClientSecret &&
		!clientSecret &&
		oauthClientSecretBindingChanged(current, buildRow(current.slug, current))
	) {
		throw new Error(oauthClientSecretReentryMessage)
	}

	if (input.existingConnectionApp) {
		const siblingCount = await countConnectionsForApp({
			db,
			userId: input.userId,
			appSlug: input.existingConnectionApp.slug,
		})
		if (siblingCount <= 1) {
			// Sole owner: update app-level fields in place, keeping slug identity.
			return save(input.existingConnectionApp.slug, input.existingConnectionApp)
		}
	}

	if (preferred) {
		const connectionCount = await countConnectionsForApp({
			db,
			userId: input.userId,
			appSlug: preferred.slug,
		})
		// An unfinished setup leaves an app with zero connections. Reuse that
		// slug when the user re-runs setup (or connects) for the same provider
		// key so we do not pile up orphan apps as they edit the client id.
		if (connectionCount === 0 && !needsSecretForRematch(preferred)) {
			return save(preferred.slug, preferred)
		}
	}

	if (current?.hasClientSecret && !clientSecret) {
		throw new Error(separateAppSecretMessage)
	}

	return create()
}

/**
 * A website save that would swap the OAuth app behind a live connection.
 * Thrown unless the request explicitly confirmed the replacement, so a stale
 * form or an agent-built link cannot silently rewrite it.
 */
export class LiveOauthAppReplaceError extends Error {
	readonly code = 'live_connection_replace'
	readonly connectionName: string
	readonly appName: string
	constructor(connectionName: string, appName: string) {
		super(
			`Connection "${connectionName}" is connected through the "${appName}" OAuth app. Saving a different client ID or endpoints replaces that app, and the connection must reconnect. Confirm the replacement, or save it as a new connection under another name. Nothing was changed.`,
		)
		this.name = 'LiveOauthAppReplaceError'
		this.connectionName = connectionName
		this.appName = appName
	}
}

/** A website "save as a new connection" whose name already exists. */
export class OauthConnectionNameTakenError extends Error {
	readonly code = 'connection_name_taken'
	constructor(connectionName: string) {
		super(
			`A connection named "${connectionName}" already exists. Pick another name for the new connection.`,
		)
		this.name = 'OauthConnectionNameTakenError'
	}
}

/**
 * Opt-in guard for website saves: {@link LiveOauthAppReplaceError} unless
 * `confirmed`, and {@link OauthConnectionNameTakenError} when `newConnection`
 * names an existing connection.
 */
export type LiveConnectionGuard = {
	confirmed: boolean
	newConnection?: boolean
}

function oauthAppEndpointsChanged(
	app: UserOauthApp,
	next: ReturnType<typeof buildOauthAppRow>,
) {
	return (
		app.clientId !== next.client_id ||
		app.tokenUrl !== next.token_url ||
		(app.authorizeUrl ?? null) !== next.authorize_url ||
		(app.deviceAuthorizationUrl ?? null) !== next.device_authorization_url
	)
}

function oauthClientSecretBindingChanged(
	app: UserOauthApp,
	next: ReturnType<typeof buildOauthAppRow>,
) {
	return (
		oauthAppEndpointsChanged(app, next) ||
		resolveTokenExchangeStyle(app) !==
			resolveTokenExchangeStyle({
				tokenUrl: next.token_url,
				tokenExchangeStyle: next.token_exchange_style,
			})
	)
}

async function assertLiveConnectionReplaceConfirmed(input: {
	db: D1Database
	userId: string
	config: OauthAppWriteConfig
	guard: LiveConnectionGuard | undefined
	appSlug?: string | null
}) {
	if (!input.guard) return
	if (!input.guard.newConnection && input.guard.confirmed) return
	const existing = await getJoinedIntegrationByName({
		db: input.db,
		userId: input.userId,
		name: canonicalIntegrationName(input.config.name),
	})
	if (input.guard.newConnection) {
		if (existing)
			throw new OauthConnectionNameTakenError(existing.connection.name)
		return
	}
	if (existing?.lane !== 'user' || !existing.connection.connectedAt) return
	const next = buildOauthAppRow({
		userId: input.userId,
		slug: existing.app.slug,
		config: input.config,
		label: null,
		createdAt: '',
		updatedAt: '',
	})
	const reusingSelectedApp =
		input.appSlug &&
		canonicalizeOauthAppSlug(input.appSlug) === existing.app.slug
	if (
		!oauthAppEndpointsChanged(existing.app, next) &&
		(reusingSelectedApp || existing.app.flow === next.flow)
	)
		return
	throw new LiveOauthAppReplaceError(
		existing.connection.name,
		existing.app.label ?? existing.app.slug,
	)
}

/**
 * Pre-flight for flows that persist later (device connect): refuse to start
 * swapping a live connection's app unless the caller confirmed it.
 */
export async function assertOauthAppReplaceConfirmed(input: {
	env: IntegrationWriteEnv
	userId: string
	config: OauthAppConfigInput
	guard: LiveConnectionGuard
}) {
	await assertLiveConnectionReplaceConfirmed({
		db: input.env.APP_DB,
		userId: input.userId,
		config: normalizeOauthAppConfig(input.config),
		guard: input.guard,
	})
}

function buildOauthAppRow(input: {
	userId: string
	slug: string
	config: OauthAppWriteConfig
	existingAuthFailureDetection?: AuthFailureDetectionRule | null
	label: string | null
	createdAt: string
	updatedAt: string
}) {
	const provider = providerFromSlug(input.slug)
	const authorization = input.config.authorization ?? null
	const tokenExchangeStyle = input.config.tokenExchangeStyle ?? null
	return {
		user_id: input.userId,
		slug: input.slug,
		provider,
		label: input.label,
		client_id: input.config.clientId,
		token_url: input.config.tokenUrl,
		authorize_url: authorization?.authorizeUrl ?? null,
		device_authorization_url:
			input.config.deviceAuthorizationUrl?.trim() || null,
		api_base_url: input.config.apiBaseUrl ?? null,
		flow: input.config.flow,
		use_pkce:
			typeof input.config.usePkce === 'boolean'
				? input.config.usePkce
					? 1
					: 0
				: null,
		token_exchange_style:
			tokenExchangeStyle === 'form' &&
			resolveTokenExchangeStyle({ tokenUrl: input.config.tokenUrl }) === 'form'
				? null
				: tokenExchangeStyle,
		scope_separator: authorization?.scopeSeparator ?? null,
		extra_authorize_params_json: JSON.stringify(
			authorization?.extraAuthorizeParams ?? {},
		),
		auth_failure_detection_json: serializeAuthFailureDetectionRule(
			input.config.authFailureDetection === undefined
				? input.existingAuthFailureDetection
				: input.config.authFailureDetection,
		),
		created_at: input.createdAt,
		updated_at: input.updatedAt,
	}
}

async function allocateAppSlug(input: {
	db: D1Database
	userId: string
	preferredSlug: string
}): Promise<string> {
	const existing = await getOauthAppBySlug({
		db: input.db,
		userId: input.userId,
		slug: input.preferredSlug,
	})
	if (!existing) return input.preferredSlug
	let suffix = 2
	while (suffix < 10_000) {
		const candidate = `${input.preferredSlug}-${suffix}`
		const conflict = await getOauthAppBySlug({
			db: input.db,
			userId: input.userId,
			slug: candidate,
		})
		if (!conflict) return candidate
		suffix += 1
	}
	throw new Error(
		`Unable to allocate an OAuth app slug for "${input.preferredSlug}".`,
	)
}

export async function setIntegrationUsage(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	name: string
	usageMode: IntegrationUsageMode
	allowedPackageIds?: Array<string>
	pinned?: { id: string; appOwnerId: string }
	audit: OrgAuditWriter | null
	/** Set when the person gave the packages this adds an expiration. */
	temporary?: TemporaryChange | null
}): Promise<UserIntegrationConnection | null> {
	const name = canonicalIntegrationName(input.name)
	if (!name) return null
	const existing = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	if (
		!existing ||
		(input.pinned
			? existing.lane !== 'user' ||
				existing.app.userId !== input.pinned.appOwnerId ||
				existing.connection.credentialId !== input.pinned.id
			: !isLocallyManagedIntegration(existing))
	)
		return null
	const usageMode = normalizeIntegrationUsageMode(input.usageMode)
	const allowedPackageIds =
		usageMode === 'packages'
			? normalizeAllowedPackages(input.allowedPackageIds ?? [])
			: []
	const updated = await updateIntegrationUsage({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
		usageMode,
		allowedPackageIds,
		pinned: input.pinned,
		// In the same batch, so a package never stays without its expiration.
		around:
			input.temporary && allowedPackageIds.length > 0
				? temporaryListGrantStatements({
						db: input.env.APP_DB,
						kind: 'integration',
						credential: existing.connection.credentialId,
						dimension: 'package',
						values: allowedPackageIds,
						temporary: input.temporary,
					})
				: null,
	})
	if (!updated) return null
	const saved = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	await auditIntegrationUsage({
		audit: input.audit,
		orgId: input.userId,
		before: existing.connection,
		after: saved?.connection ?? null,
	})
	return saved?.connection ?? null
}

export async function grantIntegrationPackage(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	name: string
	packageId: string
	audit: OrgAuditWriter | null
	/** Set when the person gave this package an expiration. */
	temporary?: TemporaryChange | null
}): Promise<UserIntegrationConnection | null> {
	const name = canonicalIntegrationName(input.name)
	const packageId = input.packageId.trim()
	if (!name || !packageId) return null
	// The list is built from a read, so it is written only over that same
	// list. When it changed in between, for example because a temporary
	// package expired, read again instead of bringing the old list back.
	for (let attempt = 0; attempt < 3; attempt++) {
		const existing = await getJoinedIntegrationByName({
			db: input.env.APP_DB,
			userId: input.userId,
			name,
		})
		if (!existing || !isLocallyManagedIntegration(existing)) return null
		if (existing.connection.usageMode === 'any') return existing.connection
		if (existing.connection.allowedPackageIds.includes(packageId)) {
			return existing.connection
		}
		const updated = await updateIntegrationUsage({
			db: input.env.APP_DB,
			userId: input.userId,
			name,
			usageMode: 'packages',
			allowedPackageIds: normalizeAllowedPackages([
				...existing.connection.allowedPackageIds,
				packageId,
			]),
			previousPackageIds: existing.connection.allowedPackageIds,
			around: input.temporary
				? temporaryListGrantStatements({
						db: input.env.APP_DB,
						kind: 'integration',
						credential: existing.connection.credentialId,
						dimension: 'package',
						values: [packageId],
						temporary: input.temporary,
					})
				: null,
		})
		if (!updated) continue
		const saved = await getJoinedIntegrationByName({
			db: input.env.APP_DB,
			userId: input.userId,
			name,
		})
		await auditIntegrationUsage({
			audit: input.audit,
			orgId: input.userId,
			before: existing.connection,
			after: saved?.connection ?? null,
		})
		return saved?.connection ?? null
	}
	return null
}

/**
 * Agent-facing package lock. See `planPackageLock`: the first lock applies,
 * widening an existing lock returns `approval_required` and changes nothing.
 * Owners add packages on the website through `grantIntegrationPackage`.
 */
export async function lockIntegrationToPackage(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	name: string
	packageId: string
	audit: OrgAuditWriter | null
}): Promise<{
	outcome: PackageLockOutcome
	connection: UserIntegrationConnection
	packageKodyId: string
}> {
	const name = canonicalIntegrationName(input.name)
	const packageId = input.packageId.trim()
	if (!name) {
		throw new Error('Integration name is required.')
	}
	if (!packageId) {
		throw new Error('Package id is required.')
	}
	const existing = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	if (!existing || !isLocallyManagedIntegration(existing)) {
		throw new McpCallerError(`Integration "${input.name}" was not found.`)
	}
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.userId,
		packageId,
	})
	if (!savedPackage) {
		throw new McpCallerError('Saved package not found for this user.')
	}
	const plan = planPackageLock({
		usageMode: existing.connection.usageMode,
		allowedPackageIds: existing.connection.allowedPackageIds,
		packageId,
	})
	const packageKodyId = savedPackage.kodyId
	if (plan.outcome !== 'locked') {
		return {
			outcome: plan.outcome,
			connection: existing.connection,
			packageKodyId,
		}
	}
	const updated = await updateIntegrationUsage({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
		usageMode: 'packages',
		allowedPackageIds: plan.allowedPackageIds,
	})
	if (!updated) {
		throw new Error(`Unable to lock integration "${name}" to a package.`)
	}
	const saved = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	if (!saved) {
		throw new Error(`Unable to lock integration "${name}" to a package.`)
	}
	await auditIntegrationUsage({
		audit: input.audit,
		orgId: input.userId,
		before: existing.connection,
		after: saved.connection,
	})
	return { outcome: 'locked', connection: saved.connection, packageKodyId }
}

function assertLocallyManagedIntegration(existing: JoinedIntegration | null) {
	if (existing && !isLocallyManagedIntegration(existing)) {
		throw new Error(
			'That connection is managed in its team organization. Choose a different connection name here.',
		)
	}
}

async function auditIntegrationUsage(input: {
	audit: OrgAuditWriter | null
	orgId: string
	before: UserIntegrationConnection
	after: UserIntegrationConnection | null
}) {
	if (!input.after) return
	const change = allowedPackagesAuditChange({
		orgId: input.orgId,
		credential: {
			id: input.after.credentialId,
			kind: 'integration',
			name: input.after.name,
		},
		before: input.before,
		after: input.after,
	})
	if (change) await recordCredentialAudit(input.audit, change)
}
