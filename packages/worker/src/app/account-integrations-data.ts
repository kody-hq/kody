import {
	AuthorizationError,
	authorizeOrgWide,
	listScopeIncludes,
	loadResourceListScope,
	type ResourceListScope,
} from '#worker/authorization/authorize.ts'
import type {
	AccountIntegrationListItem,
	AccountOauthAppListItem,
	ConnectOauthExistingConnection,
} from '#universal/loader-data.ts'
import type { PlatformIntegrationCatalogItem } from '#universal/oauth-connect.ts'
import { loadPlatformIntegrationCatalog } from '#app/platform-integration-catalog.ts'
import {
	normalizeProviderKey,
	safeParseHost,
} from '@kody-internal/shared/url-hosts.ts'
import { defaultScopesForAuthorizeHost } from '#universal/oauth-authorize-scopes.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { toOauthAppPublic } from '#mcp/capabilities/integrations/oauth-app-shared.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	findOauthAppForProviderSetup,
	getAvailablePlatformApp,
	getManagedJoinedIntegration,
	getOauthApp,
	listJoinedIntegrations,
	listOauthApps,
	oauthAppToSetupPrefill,
	toJoinedIntegrationConfig,
	type OauthAppSetupPrefill,
	type PlatformOauthApp,
} from '#worker/integrations/service.ts'
import { buildPlatformOauthAppLogoPath } from '#worker/integrations/platform-app-logo.ts'
import { isPlatformOauthAppDiscoverable } from '#worker/integrations/platform-apps.ts'
import { requiresScopeSelection } from '#worker/integrations/platform-token-options.ts'
import { buildUserOauthAppLogoPaths } from '#worker/integrations/user-oauth-app-logo.ts'
import { backfillMissingUserOauthAppFavicons } from '#worker/integrations/user-oauth-app-favicon.ts'
import {
	attachCatalogLogoPath,
	listPlatformProviderMarks,
} from '#worker/integrations/provider-marks.ts'
import type {
	JoinedIntegration,
	UserOauthApp,
	UserOauthAppWithConnectionCount,
} from '#worker/integrations/types.ts'
import { getOauthAppBySlug } from '#worker/integrations/repo.ts'
import {
	listSavedPackagesByIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export type AccountIntegrationRecord = AccountIntegrationListItem
export type AccountOauthAppRecord = AccountOauthAppListItem

function toAccountIntegrationRecord(
	entry: JoinedIntegration,
): AccountIntegrationRecord {
	const config = toJoinedIntegrationConfig(entry)
	return {
		...config,
		appSlug: entry.app.slug,
		provider: entry.app.provider,
		appLabel: entry.app.label,
		accountLabel: entry.connection.accountLabel,
		hasClientSecret: entry.lane === 'user' ? entry.app.hasClientSecret : false,
		...(entry.lane === 'platform'
			? {
					platformAllowedScopes: entry.app.allowedScopes,
					platformRequiresScopeSelection: requiresScopeSelection(
						entry.app.tokenOptions,
					),
					platformLogoPath: buildPlatformOauthAppLogoPath(entry.app),
					platformDescription: entry.app.description,
				}
			: buildUserOauthAppLogoPaths(entry.app)),
		createdAt: entry.connection.createdAt,
		updatedAt: entry.connection.updatedAt,
		usageMode: entry.connection.usageMode,
		allowedPackageIds: entry.connection.allowedPackageIds,
	}
}

function platformConnectDescription(app: PlatformOauthApp) {
	return app.visibility === 'draft'
		? ['Private preview for this workspace.', app.description]
				.filter(Boolean)
				.join(' ')
		: app.description
}

/**
 * Connect-flow payload for a published app or a workspace preview
 * the user is connecting under `requestedName`. No client secret appears:
 * the operator owns the app registration and token exchange runs host-side.
 */
function toPlatformAppPrefillRecord(
	app: PlatformOauthApp,
	requestedName: string,
): AccountIntegrationRecord {
	const providerKey = canonicalIntegrationName(requestedName) || app.slug
	return {
		name: providerKey,
		appSlug: app.slug,
		provider: app.provider,
		appLabel: app.label,
		accountLabel: null,
		tokenUrl: app.tokenUrl,
		apiBaseUrl: app.apiBaseUrl,
		flow: app.flow,
		...(typeof app.usePkce === 'boolean' ? { usePkce: app.usePkce } : {}),
		clientId: app.clientId,
		hasClientSecret: false,
		requiredHosts: app.requiredHosts,
		...(app.tokenExchangeStyle
			? { tokenExchangeStyle: app.tokenExchangeStyle }
			: {}),
		...(app.deviceAuthorizationUrl
			? { deviceAuthorizationUrl: app.deviceAuthorizationUrl }
			: {}),
		authorization: app.authorizeUrl.trim()
			? {
					authorizeUrl: app.authorizeUrl,
					scopes: app.defaultScopes,
					scopeSeparator: app.scopeSeparator,
					extraAuthorizeParams: app.extraAuthorizeParams,
				}
			: null,
		platform: true,
		platformAllowedScopes: app.allowedScopes,
		platformRequiresScopeSelection: requiresScopeSelection(app.tokenOptions),
		platformLogoPath: buildPlatformOauthAppLogoPath(app),
		platformDescription: platformConnectDescription(app),
		createdAt: app.createdAt,
		updatedAt: app.updatedAt,
	}
}

/**
 * Existing connections on a draft (or disabled) platform app stay listed so
 * tokens can keep refreshing, but reconnect is bring-your-own: keep
 * endpoints and scopes, drop the operator client id and platform-lane flags
 * so the setup form appears.
 */
function toBringYourOwnReconnectRecord(
	record: AccountIntegrationRecord,
): AccountIntegrationRecord {
	return {
		...record,
		platform: false,
		// Do not keep the leftover platform slug: hasStoredConnectClientSecret
		// treats a non-platform appSlug as a user-lane app and can pick up a
		// sibling BYO client secret.
		appSlug: '',
		clientId: '',
		hasClientSecret: false,
		platformAllowedScopes: undefined,
		platformRequiresScopeSelection: undefined,
		platformLogoPath: undefined,
		platformDescription: undefined,
	}
}

/**
 * Add-account on a leftover platform integration (`app=<platform-slug>`).
 * Reuse endpoints and scopes from a sibling platform connection the user
 * already has, but keep the new name and empty client credentials so the
 * setup form is bring-your-own.
 */
function toBringYourOwnSetupFromPlatformConnection(
	entry: Extract<JoinedIntegration, { lane: 'platform' }>,
	requestedName: string,
): AccountIntegrationRecord {
	const providerKey = canonicalIntegrationName(requestedName) || requestedName
	const record = toBringYourOwnReconnectRecord(
		toAccountIntegrationRecord(entry),
	)
	return {
		...record,
		name: providerKey,
		accountLabel: null,
		hasClientSecret: false,
	}
}

/**
 * Convert a setup prefill (exact app, sole family member, or field-wise family
 * merge) into the connect-flow payload. `requestedName` is the connection name
 * being set up — it may differ from `prefill.slug` when the app was reused
 * across accounts. Disagreed family fields are omitted / left empty so the UI
 * does not invent a secret name or endpoint.
 */
export function toAppOnlyIntegrationRecord(
	prefill: OauthAppSetupPrefill,
	requestedName: string,
): AccountIntegrationRecord {
	const providerKey =
		canonicalIntegrationName(requestedName) || prefill.slug || prefill.provider
	return {
		name: providerKey,
		appSlug: prefill.slug ?? '',
		provider: prefill.provider,
		appLabel: prefill.label,
		accountLabel: null,
		tokenUrl: prefill.tokenUrl ?? '',
		apiBaseUrl: prefill.apiBaseUrl,
		...(prefill.flow ? { flow: prefill.flow } : {}),
		...(typeof prefill.usePkce === 'boolean'
			? { usePkce: prefill.usePkce }
			: {}),
		clientId: prefill.clientId ?? '',
		hasClientSecret: prefill.hasClientSecret,
		requiredHosts: [],
		...(prefill.tokenExchangeStyle
			? { tokenExchangeStyle: prefill.tokenExchangeStyle }
			: {}),
		...(prefill.deviceAuthorizationUrl
			? { deviceAuthorizationUrl: prefill.deviceAuthorizationUrl }
			: {}),
		authorization: prefill.authorizeUrl
			? {
					authorizeUrl: prefill.authorizeUrl,
					// User-lane apps do not store scopes; connection scopes are
					// empty until the first successful connect. Prefill known
					// host defaults so /connect/oauth does not authorize without
					// a scope parameter for providers that require one.
					scopes: defaultScopesForAuthorizeHost(
						safeParseHost(prefill.authorizeUrl),
					),
					scopeSeparator: prefill.scopeSeparator,
					extraAuthorizeParams: prefill.extraAuthorizeParams ?? {},
				}
			: null,
		...(prefill.slug
			? buildUserOauthAppLogoPaths({
					slug: prefill.slug,
					logoKey: prefill.logoKey,
					logoSource: prefill.logoSource,
				})
			: {}),
		createdAt: prefill.createdAt,
		updatedAt: prefill.updatedAt,
	}
}

function connectionRef(entry: JoinedIntegration) {
	return {
		name: entry.connection.name,
		accountLabel: entry.connection.accountLabel,
	}
}

function buildUserOauthAppRecords(
	apps: ReadonlyArray<UserOauthApp | UserOauthAppWithConnectionCount>,
	joined: Awaited<ReturnType<typeof listJoinedIntegrations>>,
): Array<AccountOauthAppRecord> {
	const connectionsByAppSlug = new Map<
		string,
		Array<{ name: string; accountLabel: string | null }>
	>()
	for (const entry of joined) {
		if (entry.lane !== 'user') continue
		const existing = connectionsByAppSlug.get(entry.app.slug) ?? []
		existing.push(connectionRef(entry))
		connectionsByAppSlug.set(entry.app.slug, existing)
	}
	return apps.map((app) =>
		toOauthAppPublic(app, connectionsByAppSlug.get(app.slug) ?? []),
	)
}

function buildPlatformOauthAppRecords(
	joined: Awaited<ReturnType<typeof listJoinedIntegrations>>,
): Array<AccountOauthAppRecord> {
	const bySlug = new Map<
		string,
		{
			app: PlatformOauthApp
			connections: Array<{ name: string; accountLabel: string | null }>
		}
	>()
	for (const entry of joined) {
		if (entry.lane !== 'platform') continue
		const existing = bySlug.get(entry.app.slug)
		if (existing) {
			existing.connections.push(connectionRef(entry))
			continue
		}
		bySlug.set(entry.app.slug, {
			app: entry.app,
			connections: [connectionRef(entry)],
		})
	}
	return Array.from(bySlug.values()).map(({ app, connections }) => ({
		slug: app.slug,
		provider: app.provider,
		label: app.label,
		clientId: app.clientId,
		hasClientSecret: false,
		tokenUrl: app.tokenUrl,
		authorizeUrl: app.authorizeUrl,
		deviceAuthorizationUrl: app.deviceAuthorizationUrl,
		apiBaseUrl: app.apiBaseUrl,
		flow: app.flow,
		usePkce: app.usePkce,
		tokenExchangeStyle: app.tokenExchangeStyle,
		scopeSeparator: app.scopeSeparator,
		extraAuthorizeParams: app.extraAuthorizeParams,
		connectionCount: connections.length,
		connections,
		platform: true,
		platformLogoPath: buildPlatformOauthAppLogoPath(app),
		createdAt: app.createdAt,
		updatedAt: app.updatedAt,
	}))
}

function buildOauthAppRecords(
	apps: ReadonlyArray<UserOauthApp | UserOauthAppWithConnectionCount>,
	joined: Awaited<ReturnType<typeof listJoinedIntegrations>>,
): Array<AccountOauthAppRecord> {
	return [
		...buildUserOauthAppRecords(apps, joined),
		...buildPlatformOauthAppRecords(joined),
	].sort((left, right) => {
		const slugCompare = left.slug.localeCompare(right.slug)
		if (slugCompare !== 0) return slugCompare
		return Number(Boolean(left.platform)) - Number(Boolean(right.platform))
	})
}

/** Connections and MCP servers the caller may see: the `integrationList` scope. */
function loadIntegrationReadScope(env: Env, user: AuthenticatedUser) {
	return loadResourceListScope(
		{ env, request: user.request },
		'integration:read',
		'credential',
	)
}

/** Packages the caller may read, for usage pickers and approval labels. */
function loadPackageReadScope(env: Env, user: AuthenticatedUser) {
	return loadResourceListScope(
		{ env, request: user.request },
		'package:read',
		'package',
	)
}

function filterReadableConnections<T extends JoinedIntegration>(
	joined: ReadonlyArray<T>,
	scope: ResourceListScope,
): Array<T> {
	return joined.filter((entry) =>
		listScopeIncludes(scope, entry.connection.credentialId),
	)
}

async function canReadConnection(
	env: Env,
	user: AuthenticatedUser,
	joined: JoinedIntegration,
) {
	const scope = await loadIntegrationReadScope(env, user)
	return listScopeIncludes(scope, joined.connection.credentialId)
}

async function canReadIntegrationsOrgWide(env: Env, user: AuthenticatedUser) {
	return authorizeOrgWide({ env, request: user.request }, 'integration:read')
		.then(() => true)
		.catch((error: unknown) => {
			if (error instanceof AuthorizationError) return false
			throw error
		})
}

export async function loadIntegrationPackageOptions(
	env: Env,
	user: AuthenticatedUser,
	packageId?: string,
) {
	const userId = user.request.org.id
	const [packages, scope] = await Promise.all([
		packageId
			? listSavedPackagesByIds(env.APP_DB, {
					userId,
					packageIds: [packageId],
				})
			: listSavedPackagesByUserId(env.APP_DB, { userId }),
		loadPackageReadScope(env, user),
	])
	return packages
		.filter(({ id }) => listScopeIncludes(scope, id))
		.map(({ id, kodyId }) => ({ id, kodyId }))
}

export async function loadAccountIntegrationsData(
	env: Env,
	user: AuthenticatedUser,
	options?: {
		waitUntil?: (promise: Promise<unknown>) => void
		approvalName?: string
		approvalPackageId?: string
		includeSavedPackages?: boolean
		includePlatformCatalog?: boolean
	},
): Promise<{
	ok: true
	email: string
	username: string
	canWriteShared: boolean
	integrations: Array<AccountIntegrationRecord>
	apps: Array<AccountOauthAppRecord>
	savedPackages: Array<{ id: string; kodyId: string }>
	approval: {
		name: string
		packageId: string
		packageKodyId: string | null
		usageMode: 'any' | 'packages'
		alreadyGranted: boolean
	} | null
	platformCatalog: Array<PlatformIntegrationCatalogItem>
}> {
	const userId = user.request.org.id
	// The built-in catalog sees every connection: a name an unreadable
	// connection holds cannot be connected again, so it is not offered.
	const reads = {
		joined: listJoinedIntegrations({ env, userId }),
		marks: listPlatformProviderMarks({ db: env.APP_DB }),
	}
	const approvalName = options?.approvalName?.trim() ?? ''
	const approvalPackageId = options?.approvalPackageId?.trim() ?? ''
	const [
		joined,
		allApps,
		savedPackages,
		marks,
		platformCatalog,
		canWriteShared,
		canReadAllApps,
	] = await Promise.all([
		Promise.all([reads.joined, loadIntegrationReadScope(env, user)]).then(
			([all, scope]) => filterReadableConnections(all, scope),
		),
		listOauthApps({ env, userId }),
		options?.includeSavedPackages !== false
			? loadIntegrationPackageOptions(env, user)
			: approvalName && approvalPackageId
				? loadIntegrationPackageOptions(env, user, approvalPackageId)
				: [],
		reads.marks,
		options?.includePlatformCatalog === false
			? []
			: loadPlatformIntegrationCatalog({
					env,
					userId,
					orgSlug: user.request.org.slug,
					reads,
				}),
		authorizeOrgWide({ env, request: user.request }, 'integration:write')
			.then(() => true)
			.catch((error: unknown) => {
				if (error instanceof AuthorizationError) return false
				throw error
			}),
		canReadIntegrationsOrgWide(env, user),
	])
	// Members connect their own account through org apps, so every app stays
	// listed; without org-wide read, its connections and count are only the
	// connections the caller can read.
	const apps = canReadAllApps
		? allApps
		: allApps.map(({ connectionCount: _count, ...app }) => app)
	const integrations = joined
		.map((entry) =>
			attachCatalogLogoPath(toAccountIntegrationRecord(entry), marks),
		)
		.sort((left, right) => {
			const appCompare = left.appSlug.localeCompare(right.appSlug)
			if (appCompare !== 0) return appCompare
			return left.name.localeCompare(right.name)
		})

	await backfillMissingUserOauthAppFavicons({
		db: env.APP_DB,
		env,
		userId,
		apps: allApps,
		waitUntil: options?.waitUntil,
	})

	let approval: {
		name: string
		packageId: string
		packageKodyId: string | null
		usageMode: 'any' | 'packages'
		alreadyGranted: boolean
	} | null = null
	if (approvalName && approvalPackageId) {
		const connection = integrations.find((entry) => entry.name === approvalName)
		if (connection) {
			const savedPackage = savedPackages.find(
				(entry) => entry.id === approvalPackageId,
			)
			const usageMode = connection.usageMode === 'packages' ? 'packages' : 'any'
			approval = {
				name: approvalName,
				packageId: approvalPackageId,
				packageKodyId: savedPackage?.kodyId ?? null,
				usageMode,
				alreadyGranted:
					usageMode === 'any' ||
					(connection.allowedPackageIds ?? []).includes(approvalPackageId),
			}
		}
	}

	return {
		ok: true,
		email: user.email,
		username: user.username,
		canWriteShared,
		integrations,
		apps: buildOauthAppRecords(apps, joined).map((app) =>
			attachCatalogLogoPath(app, marks),
		),
		savedPackages,
		approval,
		platformCatalog,
	}
}

export async function loadAccountOauthAppBySlug(
	env: Env,
	user: AuthenticatedUser,
	slug: string,
): Promise<AccountOauthAppRecord | null> {
	const userId = user.request.org.id
	const app = await getOauthApp({ env, userId, slug })
	if (!app) return null
	const [joined, scope, marks] = await Promise.all([
		listJoinedIntegrations({ env, userId }),
		loadIntegrationReadScope(env, user),
		listPlatformProviderMarks({ db: env.APP_DB }),
	])
	const connections = filterReadableConnections(joined, scope)
		.filter((entry) => entry.lane === 'user' && entry.app.slug === app.slug)
		.map(({ connection }) => ({
			name: connection.name,
			accountLabel: connection.accountLabel,
		}))
	return attachCatalogLogoPath(
		toOauthAppPublic(
			{ ...app, connectionCount: connections.length },
			connections,
		),
		marks,
	)
}

export function readConnectOauthLookupOptions(searchParams: URLSearchParams) {
	const appParam = searchParams.get('app')?.trim()
	const platformParam = searchParams.get('platform')?.trim()
	return {
		appSlug: appParam
			? (normalizeProviderKey(appParam) ?? undefined)
			: undefined,
		platformSlug: platformParam
			? (normalizeProviderKey(platformParam) ?? undefined)
			: undefined,
	}
}

async function resolveAccountIntegrationByName(
	env: Env,
	user: AuthenticatedUser,
	name: string,
	options?: {
		/**
		 * Saved bring-your-own app to reuse under a new connection name
		 * (`app=<slug>`): connecting `work` on the google app must not depend
		 * on inferring that app from the typed name.
		 */
		appSlug?: string
		/**
		 * Explicit built-in intent (`platform=<slug>`). Only a published app or
		 * an active preview for this workspace may resolve here.
		 */
		platformSlug?: string
	},
): Promise<AccountIntegrationRecord | null> {
	// 1. Existing connection (reconnect) — connection name, not app slug.
	// Platform-lane rows reconnect through the built-in only while it is
	// discoverable or on a matching explicit preview. Otherwise use bring-your-own.
	// This runs before `platform=` so a built-in link never silently converts
	// a bring-your-own connection that already holds the name.
	const joined = await getManagedJoinedIntegration({
		env,
		userId: user.request.org.id,
		name,
	})
	if (joined) {
		// A connection the caller cannot read stays hidden; it also must not
		// fall through to a "new connection" prefill under its name.
		if (!(await canReadConnection(env, user, joined))) return null
		const record = toAccountIntegrationRecord(joined)
		if (
			joined.lane === 'platform' &&
			!isPlatformOauthAppDiscoverable(joined.app)
		) {
			if (options?.platformSlug === joined.app.slug && joined.app.enabled) {
				const direct = await getAvailablePlatformApp({
					env,
					slug: joined.app.slug,
					connectOrgId: user.request.org.id,
				})
				if (direct)
					return {
						...record,
						platformDescription: platformConnectDescription(direct),
					}
			}
			return toBringYourOwnReconnectRecord(record)
		}
		return record
	}

	if (options?.platformSlug) {
		const platformApp = await getAvailablePlatformApp({
			env,
			slug: options.platformSlug,
			connectOrgId: user.request.org.id,
		})
		if (platformApp) return toPlatformAppPrefillRecord(platformApp, name)
	}

	if (options?.appSlug) {
		const app = await getOauthApp({
			env,
			userId: user.request.org.id,
			slug: options.appSlug,
		})
		if (app) {
			return toAppOnlyIntegrationRecord(oauthAppToSetupPrefill(app), name)
		}
		const [allSiblings, scope] = await Promise.all([
			listJoinedIntegrations({
				env,
				userId: user.request.org.id,
			}),
			loadIntegrationReadScope(env, user),
		])
		const siblings = filterReadableConnections(allSiblings, scope)
		const platformSibling = siblings.find(
			(entry): entry is Extract<JoinedIntegration, { lane: 'platform' }> =>
				entry.lane === 'platform' && entry.app.slug === options.appSlug,
		)
		if (platformSibling) {
			return isPlatformOauthAppDiscoverable(platformSibling.app)
				? toPlatformAppPrefillRecord(platformSibling.app, name)
				: toBringYourOwnSetupFromPlatformConnection(platformSibling, name)
		}
	}

	// 2–3. Exact app slug, else field-wise provider-family prefill (shared
	// client id across github/github-kent, shared google app, etc.).
	const prefill = await findOauthAppForProviderSetup({
		env,
		userId: user.request.org.id,
		name,
	})
	if (prefill) {
		return toAppOnlyIntegrationRecord(prefill, name)
	}

	return null
}

export async function loadAccountIntegrationByName(
	env: Env,
	user: AuthenticatedUser,
	name: string,
	options?: Parameters<typeof resolveAccountIntegrationByName>[3],
): Promise<AccountIntegrationRecord | null> {
	const [record, marks] = await Promise.all([
		resolveAccountIntegrationByName(env, user, name, options),
		listPlatformProviderMarks({ db: env.APP_DB }),
	])
	return record ? attachCatalogLogoPath(record, marks) : null
}

/**
 * The connection currently stored under `name`, summarized so the connect
 * page can warn before an OAuth flow would replace it with a different app.
 */
export async function loadExistingConnectionSummary(
	env: Env,
	user: AuthenticatedUser,
	name: string,
): Promise<ConnectOauthExistingConnection | null> {
	const joined = await getManagedJoinedIntegration({
		env,
		userId: user.request.org.id,
		name,
	})
	if (!joined || !(await canReadConnection(env, user, joined))) return null
	const connected = Boolean(joined.connection.connectedAt)
	if (joined.lane === 'platform') {
		return {
			lane: 'platform',
			appSlug: joined.app.slug,
			appName: joined.app.slug,
			connected,
			identity: null,
		}
	}
	return {
		lane: 'user',
		appSlug: joined.app.slug,
		appName: joined.app.label ?? joined.app.slug,
		connected,
		identity: {
			clientId: joined.app.clientId,
			tokenUrl: joined.app.tokenUrl,
			authorizeUrl: joined.app.authorizeUrl,
			deviceAuthorizationUrl: joined.app.deviceAuthorizationUrl,
			flow: joined.app.flow,
		},
	}
}

/**
 * True when the user-lane app already stores a client secret
 * the connect page can reuse.
 */
export async function hasStoredConnectClientSecret(
	env: Env,
	user: AuthenticatedUser,
	name: string,
	record: AccountIntegrationRecord | null,
): Promise<boolean> {
	void name
	if (record?.hasClientSecret) return true
	if (!record?.appSlug || record.platform) return false
	const app = await getOauthAppBySlug({
		db: env.APP_DB,
		userId: user.request.org.id,
		slug: record.appSlug,
	})
	return app?.hasClientSecret ?? false
}
