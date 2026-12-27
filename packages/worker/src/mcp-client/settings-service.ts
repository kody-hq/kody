import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	isValidMcpServerName,
	mcpServerAuthorizationHeaders,
	normalizeMcpServerBearerToken,
	normalizeMcpServerName,
	validateMcpServerUrl,
	type McpServerRef,
} from '@kody-internal/shared/mcp-servers.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	normalizeMcpServerExposure,
	type McpServerExposure,
} from './exposure.ts'
import {
	normalizeAllowedPackages,
	planPackageLock,
	type PackageLockOutcome,
} from '#worker/secrets/allowed-packages.ts'
import {
	encryptMcpServerOAuthClientSecret,
	mcpServerOAuthClientSecretContext,
} from '#worker/secrets/crypto.ts'
import { getCanonicalAppBaseUrl } from '#worker/app-base-url.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import {
	mcpServerOAuthCallbackPath,
	resolveMcpClientMetadataUrl,
} from './client-id-metadata.ts'
import {
	createMcpClientHubClient,
	reconcileMcpPackageWatches,
} from './hub-client.ts'
import { isIntegrationNameTaken } from '#worker/integrations/repo.ts'
import {
	allowedPackagesAuditChange,
	credentialAuditActions,
	recordCredentialAudit,
} from '#worker/credentials/credential-audit.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { mcpOAuthScopesSchema } from './oauth-scopes.ts'
import { mcpAllowedToolsSchema } from './tool-limit.ts'
import { mcpOAuthAttemptActorFromIds } from './oauth-attempt.ts'
import { scheduleMcpServerFaviconFill } from './mcp-server-favicon.ts'
import { deleteMcpServerLogoAsset } from './mcp-server-logo.ts'
import {
	mcpServerLastErrorDisplayMessage,
	parseStoredMcpServerLastError,
	stringifyMcpServerLastError,
} from './oauth-settle-error.ts'
import { isMcpOAuthReadyWarning } from './oauth-token-recovery.ts'
import {
	filterEnabledMcpServerRefsForCaller,
	type EnabledMcpServerRef,
} from './package-access.ts'
import {
	deleteMcpServerSettingRow,
	getHostedMcpSetupName,
	getMcpServerSettingRowById,
	getMcpServerSettingRowByName,
	insertMcpServerSettingRow,
	listEnabledMcpServerSettingRows,
	listMcpServerSettingRows,
	updateMcpServerSettingLastErrorRow,
	updateMcpServerExposureRow,
	updateMcpServerSettingRow,
	renameMcpServerSettingRow,
	updateMcpServerSettingUsageRow,
} from './settings-repo.ts'
import type {
	McpServerSettingMetadata,
	McpServerSettingRow,
} from './settings-types.ts'
import type {
	McpServerConnectResult,
	McpServerOAuthClientChange,
	McpServerLastError,
} from './types.ts'
import {
	normalizeMcpServerUsageMode,
	type McpServerUsageMode,
} from './usage-mode.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

function buildMcpServerOAuthCallbackUrl(baseUrl: string) {
	const origin = baseUrl.trim().replace(/\/+$/, '')
	return `${origin}${mcpServerOAuthCallbackPath}`
}

/**
 * Stable OAuth client origin + callback for user-added MCP servers.
 *
 * Prefer the configured canonical `APP_BASE_URL` (not the request host) so
 * CIMD and DCR always advertise one allowlistable redirect URI during
 * dual-host domain migrations. `clientMetadataUrl` is set only for HTTPS
 * origins (MCP CIMD requires https).
 */
export function resolveMcpServerOAuthClientUrls(input: {
	env: { APP_BASE_URL?: string | null; PACKAGE_APP_BASE_URL?: string | null }
	requestUrl?: string | URL | null
}) {
	const clientOrigin = getCanonicalAppBaseUrl({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const callbackUrl = buildMcpServerOAuthCallbackUrl(clientOrigin)
	return {
		clientOrigin,
		callbackUrl,
		clientMetadataUrl: resolveMcpClientMetadataUrl(callbackUrl) ?? null,
	}
}

function toMetadata(row: McpServerSettingRow): McpServerSettingMetadata {
	return {
		id: row.id,
		...(row.hostedListing ? { hostedListing: row.hostedListing } : {}),
		name: row.name,
		url: row.url,
		enabled: row.enabled,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		logoKey: row.logo_key,
		logoContentType: row.logo_content_type,
		logoSource: row.logo_source,
		faviconSourceHost: row.favicon_source_host,
		usageMode: row.usage_mode,
		allowedPackageIds: [...row.allowedPackageIds],
		lastError: mcpServerLastErrorDisplayMessage(
			parseStoredMcpServerLastError(row.last_error),
		),
		exposure: row.exposure,
	}
}

export async function listMcpServerSettings(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}): Promise<Array<McpServerSettingMetadata>> {
	const rows = await listMcpServerSettingRows({
		db: input.env.APP_DB,
		userId: input.userId,
	})
	return rows.map(toMetadata)
}

async function listEnabledMcpServerRefs(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}): Promise<Array<EnabledMcpServerRef>> {
	const rows = await listEnabledMcpServerSettingRows({
		db: input.env.APP_DB,
		userId: input.userId,
	})
	return rows.map((row) => ({
		serverId: row.id,
		name: row.name,
		usageMode: row.usage_mode,
		allowedPackageIds: [...row.allowedPackageIds],
		exposure: row.exposure,
	}))
}

export const enabledMcpServerRefsCacheTtlMs = 30_000
const enabledMcpServerRefsCacheLimit = 200

function createEnabledMcpServerRefsCache() {
	return new PromiseLruCache<ReadonlyArray<EnabledMcpServerRef>>({
		ttlMs: enabledMcpServerRefsCacheTtlMs,
		limit: enabledMcpServerRefsCacheLimit,
	})
}

const enabledMcpServerRefsCache = createEnabledMcpServerRefsCache()

/**
 * Short-TTL per-user cache over {@link listEnabledMcpServerRefs} for hot
 * invocation paths (capability-registry / runtime metadata assembly, which
 * otherwise pay this D1 read on every run). Mutations in this module
 * invalidate eagerly, so the same-isolate staleness after add / enable /
 * delete is zero; other isolates converge within the TTL — the same bound
 * the MCP hub snapshot cache already uses. Settings UI
 * reads should keep using the uncached functions.
 */
export function listEnabledMcpServerRefsCached(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}): Promise<ReadonlyArray<EnabledMcpServerRef>> {
	return enabledMcpServerRefsCache.getOrCreate({
		cacheKey: input.userId,
		create: async () => Object.freeze(await listEnabledMcpServerRefs(input)),
	})
}

export async function listVisibleEnabledMcpServerRefsCached(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageId?: string | null
}): Promise<ReadonlyArray<McpServerRef>> {
	const refs = await listEnabledMcpServerRefsCached(input)
	return filterEnabledMcpServerRefsForCaller({
		refs,
		packageId: input.packageId,
	})
}

export function invalidateEnabledMcpServerRefsCache(input: {
	userId: OwnerId
}) {
	enabledMcpServerRefsCache.delete(input.userId)
}

function validateNameOrThrow(name: string) {
	const normalized = normalizeMcpServerName(name)
	if (!normalized) {
		throw new McpCallerError('Server name is required.')
	}
	if (!isValidMcpServerName(normalized)) {
		throw new McpCallerError(
			'Server name must use lowercase letters, numbers, and dashes; start and end with a letter or number; and be at most 64 characters.',
		)
	}
	return normalized
}

const mcpServerSettingNotFoundMessage = 'MCP server setting not found.'

const mcpServerDuplicateNameMessage =
	'An MCP server with this name already exists. Pick another name, or call mcpServerList to find the existing server and use mcpServerReconnect or mcpServerRemove as needed.'

export async function addMcpServer(input: {
	env: Env
	userId: OwnerId
	name: string
	url: string
	baseUrl: string
	/** Signed-in person who started the add; stamped onto in-flight OAuth attempts. */
	personId?: string | null
	/**
	 * Optional static credential for servers that authenticate with a bearer
	 * token (or other Authorization scheme) instead of OAuth. Never stored in
	 * D1 — only forwarded into the hub DO's Agents SDK server options.
	 */
	bearerToken?: string | null
	oauthScopes?: Array<string>
	allowedTools?: Array<string>
	/** Reviewed directory name for package matching. Never infer it from a local alias. */
	hostedProvider?: string
	waitUntil?: (promise: Promise<unknown>) => void
	audit: OrgAuditWriter | null
}): Promise<{
	setting: McpServerSettingMetadata
	connection: McpServerConnectResult
}> {
	const name = validateNameOrThrow(input.name)
	const urlValidation = validateMcpServerUrl(input.url)
	if (!urlValidation.ok || !urlValidation.url) {
		throw new McpCallerError(urlValidation.error ?? 'Server URL is invalid.')
	}
	const tokenValidation = normalizeMcpServerBearerToken(input.bearerToken)
	if (!tokenValidation.ok) {
		throw new McpCallerError(
			tokenValidation.error ?? 'Bearer token is invalid.',
		)
	}
	const headers = mcpServerAuthorizationHeaders(tokenValidation.authorization)
	if (
		input.allowedTools !== undefined &&
		!mcpAllowedToolsSchema.safeParse(input.allowedTools).success
	)
		throw new McpCallerError(
			'Provide a non-empty list of distinct MCP tool names.',
		)
	if (input.oauthScopes !== undefined) {
		if (headers)
			throw new McpCallerError(
				'Choose either OAuth permissions or a static credential.',
			)
		if (!mcpOAuthScopesSchema.safeParse(input.oauthScopes).success)
			throw new McpCallerError(
				'Provide a non-empty list of distinct OAuth permission names.',
			)
	}
	const lookup = { db: input.env.APP_DB, userId: input.userId, name }
	if (input.hostedProvider) {
		if ((await getHostedMcpSetupName(lookup)) !== name)
			throw new McpCallerError(
				'This connection name is already in use. Reload setup to choose another name.',
			)
	} else if (await getMcpServerSettingRowByName(lookup)) {
		throw new McpCallerError(mcpServerDuplicateNameMessage)
	}

	const now = new Date().toISOString()
	const row = {
		id: crypto.randomUUID(),
		user_id: input.userId,
		name,
		url: urlValidation.url,
		enabled: true,
		created_at: now,
		updated_at: now,
		logo_key: null,
		logo_content_type: null,
		logo_source: null,
		favicon_source_host: null,
		usage_mode: 'any',
		allowedPackageIds: [],
		last_error: null,
		exposure: null,
	} satisfies McpServerSettingRow

	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	const rollback = () =>
		hub
			.removeServer({ serverId: row.id })
			.catch((error) => reportHandledError('mcp-server-add-rollback', error))
	let connection: McpServerConnectResult
	try {
		connection = await hub.addServer({
			serverId: row.id,
			name,
			url: urlValidation.url,
			callbackUrl: buildMcpServerOAuthCallbackUrl(input.baseUrl),
			actor: mcpOAuthAttemptActorFromIds({
				ownerOrgId: input.userId,
				personId: input.personId,
			}),
			...(headers ? { headers } : {}),
			...(input.oauthScopes ? { oauthScopes: input.oauthScopes } : {}),
			...(input.allowedTools ? { allowedTools: input.allowedTools } : {}),
		})
	} catch (error) {
		// A rejected registration can already have written its limits.
		if (input.oauthScopes || input.allowedTools) await rollback()
		const message = getErrorMessage(error)
		throw new Error(`Unable to connect to MCP server: ${message}`)
	}
	try {
		await insertMcpServerSettingRow({
			db: input.env.APP_DB,
			row,
			hostedProvider: input.hostedProvider,
		})
	} catch (error) {
		// Roll back the hub registration so a failed insert does not leave
		// orphaned connection state (or OAuth data) with no D1 record to
		// manage it.
		await rollback()
		throw error
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	// A package can already subscribe to this server by name.
	await reconcileMcpPackageWatches({
		env: input.env,
		userId: input.userId,
		serverChanged: true,
	})
	await recordCredentialAudit(input.audit, {
		orgId: input.userId,
		credential: { id: row.id, kind: 'mcp-server', name },
		action: credentialAuditActions.created,
		details: { fields: [] },
	})
	const lastErrorJson = connection.lastError
		? stringifyMcpServerLastError(connection.lastError)
		: null
	if (connection.lastError) {
		await setMcpServerLastError({
			env: input.env,
			userId: input.userId,
			id: row.id,
			lastError: connection.lastError,
		})
	}
	await scheduleMcpServerFaviconFill({
		db: input.env.APP_DB,
		env: input.env,
		userId: input.userId,
		serverId: row.id,
		waitUntil: input.waitUntil,
	})
	return {
		setting: toMetadata({
			...row,
			hostedListing: input.hostedProvider,
			last_error: lastErrorJson,
		}),
		connection,
	}
}

export async function setMcpServerEnabled(input: {
	env: Env
	userId: OwnerId
	id: string
	enabled: boolean
	audit: OrgAuditWriter | null
}): Promise<McpServerSettingMetadata> {
	const existing = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		throw new McpCallerError(mcpServerSettingNotFoundMessage)
	}
	const now = new Date().toISOString()
	const row = {
		...existing,
		enabled: input.enabled,
		updated_at: now,
	} satisfies McpServerSettingRow
	const updated = await updateMcpServerSettingRow({
		db: input.env.APP_DB,
		row,
	})
	if (!updated) {
		throw new McpCallerError(mcpServerSettingNotFoundMessage)
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	// Package topics name a server, so they follow it when it changes.
	await reconcileMcpPackageWatches({
		env: input.env,
		userId: input.userId,
		serverChanged: true,
	})
	if (Boolean(existing.enabled) !== input.enabled) {
		await recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: { id: existing.id, kind: 'mcp-server', name: existing.name },
			action: credentialAuditActions.enabledChanged,
			details: {
				enabled: { before: Boolean(existing.enabled), after: input.enabled },
				fields: ['enabled'],
			},
		})
	}
	return toMetadata(row)
}

/**
 * Renames a saved server in place. Its id stays, so grants, package
 * credential mappings, OAuth state, and history follow.
 */
/**
 * Choose what this server publishes on Kody's own /mcp endpoint. Null
 * publishes nothing.
 */
export async function setMcpServerExposure(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	exposure: McpServerExposure | null
	audit: OrgAuditWriter | null
}): Promise<McpServerSettingMetadata> {
	const existing = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) throw new McpCallerError(mcpServerSettingNotFoundMessage)
	const exposure = normalizeMcpServerExposure(input.exposure)
	const updated = await updateMcpServerExposureRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
		exposure,
	})
	if (!updated) throw new McpCallerError(mcpServerSettingNotFoundMessage)
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	if (JSON.stringify(existing.exposure ?? null) !== JSON.stringify(exposure)) {
		await recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: { id: existing.id, kind: 'mcp-server', name: existing.name },
			action: credentialAuditActions.detailsUpdated,
			details: { fields: ['exposure'] },
		})
	}
	return toMetadata({ ...existing, exposure })
}

export async function renameMcpServer(input: {
	env: Env
	userId: OwnerId
	id: string
	name: string
}): Promise<McpServerSettingMetadata> {
	const name = validateNameOrThrow(input.name)
	const existing = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		throw new McpCallerError(mcpServerSettingNotFoundMessage)
	}
	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	if (existing.name === name) {
		// Repairs the hub label when an earlier rename saved the name first.
		await hub.renameServer({ serverId: existing.id, name })
		return toMetadata(existing)
	}
	if (
		await isIntegrationNameTaken({
			db: input.env.APP_DB,
			userId: input.userId,
			name,
		})
	) {
		throw new McpCallerError(
			`An OAuth connection or MCP server named "${name}" already exists in this org. Pick another name.`,
		)
	}
	const row = {
		...existing,
		name,
		updated_at: new Date().toISOString(),
	} satisfies McpServerSettingRow
	const updated = await renameMcpServerSettingRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: existing.id,
		fromName: existing.name,
		toName: name,
		updatedAt: row.updated_at,
	})
	if (!updated) {
		throw new McpCallerError(
			'The server changed while renaming it. Try the rename again.',
		)
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	// Package topics name a server, so they follow it when it changes.
	await reconcileMcpPackageWatches({
		env: input.env,
		userId: input.userId,
		serverChanged: true,
	})
	await hub.renameServer({ serverId: existing.id, name })
	return toMetadata(row)
}

export async function deleteMcpServer(input: {
	env: Env
	userId: OwnerId
	id: string
	audit: OrgAuditWriter | null
}): Promise<boolean> {
	const existing = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) return false
	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	await hub.removeServer({ serverId: input.id })
	const deleted = await deleteMcpServerSettingRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	// Package topics name a server, so they follow it when it changes.
	await reconcileMcpPackageWatches({
		env: input.env,
		userId: input.userId,
		serverChanged: true,
	})
	if (deleted) {
		if ('COMMUNITY_ASSETS' in input.env && input.env.COMMUNITY_ASSETS) {
			await deleteMcpServerLogoAsset({
				db: input.env.APP_DB,
				env: input.env,
				logoKey: existing.logo_key,
			})
		}
		await recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: { id: existing.id, kind: 'mcp-server', name: existing.name },
			action: credentialAuditActions.deleted,
			details: { fields: [] },
		})
	}
	return deleted
}

/**
 * Save, replace, or remove (`client: null`) a server's pre-registered OAuth
 * client and restart authorization with it. The secret is sealed here and
 * only the sealed form reaches the hub, which is the one store for the
 * client; its snapshot carries the public client id.
 */
export async function setMcpServerPreRegisteredOAuthClient(input: {
	env: Env
	userId: OwnerId
	id: string
	callbackUrl: string
	personId?: string | null
	client: { clientId: string; clientSecret: string } | null
}): Promise<
	McpServerOAuthClientChange & { setting: McpServerSettingMetadata }
> {
	const existing = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		throw new McpCallerError(mcpServerSettingNotFoundMessage)
	}
	const sealed = input.client
		? {
				clientId: input.client.clientId,
				sealedClientSecret: await encryptMcpServerOAuthClientSecret(
					input.env,
					input.client.clientSecret,
					mcpServerOAuthClientSecretContext(existing.id),
				),
			}
		: null
	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	let change: McpServerOAuthClientChange
	try {
		change = await hub.setPreRegisteredOAuthClient({
			serverId: existing.id,
			callbackUrl: input.callbackUrl,
			client: sealed,
			actor: mcpOAuthAttemptActorFromIds({
				ownerOrgId: input.userId,
				personId: input.personId,
			}),
		})
	} catch (error) {
		throw new Error(
			`Unable to update the OAuth client: ${getErrorMessage(error)}`,
		)
	}
	if (change.changed) {
		await persistMcpServerLastErrorIfChanged({
			env: input.env,
			userId: input.userId,
			id: existing.id,
			state: change.connection.state,
			lastError: change.connection.lastError ?? null,
		})
	}
	return { ...change, setting: toMetadata(existing) }
}

export async function getMcpServerSettingById(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
}): Promise<McpServerSettingMetadata | null> {
	const row = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	return row ? toMetadata(row) : null
}

export async function setMcpServerUsage(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	usageMode: McpServerUsageMode
	allowedPackageIds?: Array<string>
	audit: OrgAuditWriter | null
}): Promise<McpServerSettingMetadata> {
	const existing = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		throw new McpCallerError(mcpServerSettingNotFoundMessage)
	}
	const usageMode = normalizeMcpServerUsageMode(input.usageMode)
	const requestedPackageIds =
		usageMode === 'packages'
			? normalizeAllowedPackages(input.allowedPackageIds ?? [])
			: []
	const packages = await Promise.all(
		requestedPackageIds.map((packageId) =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.userId,
				packageId,
			}),
		),
	)
	const previouslyAllowedPackageIds = new Set(existing.allowedPackageIds)
	if (
		requestedPackageIds.some(
			(packageId, index) =>
				!packages[index] && !previouslyAllowedPackageIds.has(packageId),
		)
	) {
		throw new McpCallerError(
			'Every allowed package must be a saved package in this organization.',
		)
	}
	const allowedPackageIds = requestedPackageIds.filter(
		(_packageId, index) => packages[index],
	)
	const updated = await updateMcpServerSettingUsageRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
		usageMode,
		allowedPackageIds,
	})
	if (!updated) {
		throw new McpCallerError(mcpServerSettingNotFoundMessage)
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	// A package that lost its approval loses its watches and event deliveries.
	if ('MCP_CLIENT_HUB' in input.env) {
		await reconcileMcpPackageWatches({
			env: input.env as Env,
			userId: input.userId,
		})
	}
	const usageChange = allowedPackagesAuditChange({
		orgId: input.userId,
		credential: { id: existing.id, kind: 'mcp-server', name: existing.name },
		before: {
			usageMode: existing.usage_mode,
			allowedPackageIds: existing.allowedPackageIds,
		},
		after: { usageMode, allowedPackageIds },
	})
	if (usageChange) await recordCredentialAudit(input.audit, usageChange)
	return toMetadata({
		...existing,
		usage_mode: usageMode,
		allowedPackageIds,
		updated_at: new Date().toISOString(),
	})
}

/**
 * Agent-facing package lock. See `planPackageLock`: the first lock applies,
 * widening an existing lock returns `approval_required` and changes nothing.
 * The website usage action requires `integration:write` on the server.
 */
export async function lockMcpServerToPackage(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	packageId: string
	audit: OrgAuditWriter | null
}): Promise<{
	outcome: PackageLockOutcome
	server: McpServerSettingMetadata
	packageKodyId: string
}> {
	const packageId = input.packageId.trim()
	if (!packageId) {
		throw new McpCallerError('Package id is required.')
	}
	const existing = await getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		throw new McpCallerError(mcpServerSettingNotFoundMessage)
	}
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.userId,
		packageId,
	})
	if (!savedPackage) {
		throw new McpCallerError('Saved package not found for this user.')
	}
	const plan = planPackageLock({
		usageMode: normalizeMcpServerUsageMode(existing.usage_mode),
		allowedPackageIds: existing.allowedPackageIds,
		packageId,
	})
	const packageKodyId = savedPackage.kodyId
	if (plan.outcome !== 'locked') {
		return {
			outcome: plan.outcome,
			server: toMetadata(existing),
			packageKodyId,
		}
	}
	const server = await setMcpServerUsage({
		env: input.env,
		userId: input.userId,
		id: input.id,
		usageMode: 'packages',
		allowedPackageIds: plan.allowedPackageIds,
		audit: input.audit,
	})
	return { outcome: 'locked', server, packageKodyId }
}

export async function setMcpServerLastError(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	lastError: McpServerLastError | null
}): Promise<boolean> {
	return updateMcpServerSettingLastErrorRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
		lastError: stringifyMcpServerLastError(input.lastError),
	})
}

export async function persistMcpServerLastErrorIfChanged(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	state: string
	lastError: McpServerLastError | null
}): Promise<void> {
	try {
		const existing = await getMcpServerSettingById({
			env: input.env,
			userId: input.userId,
			id: input.id,
		})
		if (!existing) return
		const lastError = input.lastError
		if (
			lastError &&
			input.state === 'ready' &&
			isMcpOAuthReadyWarning(lastError)
		) {
			if (existing.lastError === lastError.message) return
			await setMcpServerLastError({
				env: input.env,
				userId: input.userId,
				id: input.id,
				lastError,
			})
			return
		}
		if (
			input.state === 'ready' ||
			(input.state === 'authenticating' && !input.lastError)
		) {
			if (existing.lastError) {
				await setMcpServerLastError({
					env: input.env,
					userId: input.userId,
					id: input.id,
					lastError: null,
				})
			}
			return
		}
		if (!input.lastError) return
		if (existing.lastError === input.lastError.message) return
		await setMcpServerLastError({
			env: input.env,
			userId: input.userId,
			id: input.id,
			lastError: input.lastError,
		})
	} catch (error) {
		reportHandledError('persist-mcp-server-last-error-write', error)
		// Status reads and reconnect results stay valid if D1 persist fails.
	}
}
