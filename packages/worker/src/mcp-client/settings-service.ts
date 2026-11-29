// effect-edge: PromiseLruCache create callback expects a Promise-returning thunk
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	normalizeAllowedPackages,
	planPackageLock,
	type PackageLockOutcome,
} from '#mcp/secrets/allowed-packages.ts'
import {
	encryptMcpServerOAuthClientSecret,
	mcpServerOAuthClientSecretContext,
} from '#mcp/secrets/crypto.ts'
import { getCanonicalAppBaseUrl } from '#worker/app-base-url.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import {
	mcpServerOAuthCallbackPath,
	resolveMcpClientMetadataUrl,
} from './client-id-metadata.ts'
import { createMcpClientHubClient } from './hub-client.ts'
import { isIntegrationNameTaken } from '#worker/integrations/repo.ts'
import {
	allowedPackagesAuditChange,
	credentialAuditActions,
	recordCredentialAudit,
} from '#worker/credentials/credential-audit.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { mcpOAuthAttemptActorFromIds } from './oauth-attempt.ts'
import { scheduleMcpServerFaviconFill } from './mcp-server-favicon.ts'
import { deleteMcpServerLogoAsset } from './mcp-server-logo.ts'
import {
	mcpServerLastErrorDisplayMessage,
	parseStoredMcpServerLastError,
	stringifyMcpServerLastError,
} from './oauth-settle-error.ts'
import { isMcpOAuthMissingRefreshGrantLastError } from './oauth-token-recovery.ts'
import {
	filterEnabledMcpServerRefsForCaller,
	type EnabledMcpServerRef,
} from './package-access.ts'
import {
	deleteMcpServerSettingRow,
	getMcpServerSettingRowById,
	getMcpServerSettingRowByName,
	insertMcpServerSettingRow,
	listEnabledMcpServerSettingRows,
	listMcpServerSettingRows,
	updateMcpServerSettingLastErrorRow,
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

export { mcpServerOAuthCallbackPath } from './client-id-metadata.ts'

export function buildMcpServerOAuthCallbackUrl(baseUrl: string) {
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
	}
}

export const listMcpServerSettings = Effect.fn(
	'mcp-client.settings-service.listMcpServerSettings',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}): Effect.fn.Return<Array<McpServerSettingMetadata>, unknown> {
	const rows = yield* listMcpServerSettingRows({
		db: input.env.APP_DB,
		userId: input.userId,
	})
	return rows.map(toMetadata)
})

export const listEnabledMcpServerRefs = Effect.fn(
	'mcp-client.settings-service.listEnabledMcpServerRefs',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}): Effect.fn.Return<Array<EnabledMcpServerRef>, unknown> {
	const rows = yield* listEnabledMcpServerSettingRows({
		db: input.env.APP_DB,
		userId: input.userId,
	})
	return rows.map((row) => ({
		serverId: row.id,
		name: row.name,
		usageMode: row.usage_mode,
		allowedPackageIds: [...row.allowedPackageIds],
	}))
})

export const enabledMcpServerRefsCacheTtlMs = 30_000
export const enabledMcpServerRefsCacheLimit = 200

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
export const listEnabledMcpServerRefsCached = Effect.fn(
	'mcp-client.settings-service.listEnabledMcpServerRefsCached',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}): Effect.fn.Return<ReadonlyArray<EnabledMcpServerRef>, unknown> {
	return yield* legacy('mcp-client.enabledRefsCache.getOrCreate', () =>
		enabledMcpServerRefsCache.getOrCreate({
			cacheKey: input.userId,
			create: () =>
				runEdge(
					listEnabledMcpServerRefs(input).pipe(
						Effect.map((refs) => Object.freeze(refs)),
					),
				),
		}),
	)
})

export const listVisibleEnabledMcpServerRefsCached = Effect.fn(
	'mcp-client.settings-service.listVisibleEnabledMcpServerRefsCached',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageId?: string | null
}): Effect.fn.Return<ReadonlyArray<McpServerRef>, unknown> {
	const refs = yield* listEnabledMcpServerRefsCached(input)
	return filterEnabledMcpServerRefsForCaller({
		refs,
		packageId: input.packageId,
	})
})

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

export const addMcpServer = Effect.fn(
	'mcp-client.settings-service.addMcpServer',
)(function* (input: {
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
	waitUntil?: (promise: Promise<unknown>) => void
	audit: OrgAuditWriter | null
}): Effect.fn.Return<
	{
		setting: McpServerSettingMetadata
		connection: McpServerConnectResult
	},
	unknown
> {
	const name = yield* Effect.try({
		try: () => validateNameOrThrow(input.name),
		catch: (error) => error,
	})
	const urlValidation = validateMcpServerUrl(input.url)
	if (!urlValidation.ok || !urlValidation.url) {
		return yield* Effect.fail(
			new McpCallerError(urlValidation.error ?? 'Server URL is invalid.'),
		)
	}
	const tokenValidation = normalizeMcpServerBearerToken(input.bearerToken)
	if (!tokenValidation.ok) {
		return yield* Effect.fail(
			new McpCallerError(tokenValidation.error ?? 'Bearer token is invalid.'),
		)
	}
	const headers = mcpServerAuthorizationHeaders(tokenValidation.authorization)
	const existing = yield* getMcpServerSettingRowByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name,
	})
	if (existing) {
		return yield* Effect.fail(new McpCallerError(mcpServerDuplicateNameMessage))
	}

	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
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
	} satisfies McpServerSettingRow

	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	const addExit = yield* Effect.exit(
		hub.addServer({
			serverId: row.id,
			name,
			url: urlValidation.url,
			callbackUrl: buildMcpServerOAuthCallbackUrl(input.baseUrl),
			actor: mcpOAuthAttemptActorFromIds({
				ownerOrgId: input.userId,
				personId: input.personId,
			}),
			...(headers ? { headers } : {}),
		}),
	)
	if (Exit.isFailure(addExit)) {
		const message = getErrorMessage(Cause.squash(addExit.cause))
		return yield* Effect.fail(
			new Error(`Unable to connect to MCP server: ${message}`),
		)
	}
	const connection = addExit.value
	const insertExit = yield* Effect.exit(
		insertMcpServerSettingRow({ db: input.env.APP_DB, row }),
	)
	if (Exit.isFailure(insertExit)) {
		// Roll back the hub registration so a failed insert does not leave
		// orphaned connection state (or OAuth data) with no D1 record to
		// manage it.
		yield* Effect.exit(hub.removeServer({ serverId: row.id }))
		return yield* Effect.fail(Cause.squash(insertExit.cause))
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	yield* legacy('credentials.recordCredentialAudit', () =>
		recordCredentialAudit(input.audit, {
			orgId: input.userId,
			credential: { id: row.id, kind: 'mcp-server', name },
			action: credentialAuditActions.created,
			details: { fields: [] },
		}),
	)
	const lastErrorJson = connection.lastError
		? stringifyMcpServerLastError(connection.lastError)
		: null
	if (connection.lastError) {
		yield* setMcpServerLastError({
			env: input.env,
			userId: input.userId,
			id: row.id,
			lastError: connection.lastError,
		})
	}
	yield* scheduleMcpServerFaviconFill({
		db: input.env.APP_DB,
		env: input.env,
		userId: input.userId,
		serverId: row.id,
		waitUntil: input.waitUntil,
	})
	return {
		setting: toMetadata({
			...row,
			last_error: lastErrorJson,
		}),
		connection,
	}
})

export const setMcpServerEnabled = Effect.fn(
	'mcp-client.settings-service.setMcpServerEnabled',
)(function* (input: {
	env: Env
	userId: OwnerId
	id: string
	enabled: boolean
	audit: OrgAuditWriter | null
}): Effect.fn.Return<McpServerSettingMetadata, unknown> {
	const existing = yield* getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		return yield* Effect.fail(
			new McpCallerError(mcpServerSettingNotFoundMessage),
		)
	}
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const row = {
		...existing,
		enabled: input.enabled,
		updated_at: now,
	} satisfies McpServerSettingRow
	const updated = yield* updateMcpServerSettingRow({
		db: input.env.APP_DB,
		row,
	})
	if (!updated) {
		return yield* Effect.fail(
			new McpCallerError(mcpServerSettingNotFoundMessage),
		)
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	if (Boolean(existing.enabled) !== input.enabled) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, {
				orgId: input.userId,
				credential: {
					id: existing.id,
					kind: 'mcp-server',
					name: existing.name,
				},
				action: credentialAuditActions.enabledChanged,
				details: {
					enabled: { before: Boolean(existing.enabled), after: input.enabled },
					fields: ['enabled'],
				},
			}),
		)
	}
	return toMetadata(row)
})

/**
 * Renames a saved server in place. Its id stays, so grants, package
 * credential mappings, OAuth state, and history follow.
 */
export const renameMcpServer = Effect.fn(
	'mcp-client.settings-service.renameMcpServer',
)(function* (input: {
	env: Env
	userId: OwnerId
	id: string
	name: string
}): Effect.fn.Return<McpServerSettingMetadata, unknown> {
	const name = yield* Effect.try({
		try: () => validateNameOrThrow(input.name),
		catch: (error) => error,
	})
	const existing = yield* getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		return yield* Effect.fail(
			new McpCallerError(mcpServerSettingNotFoundMessage),
		)
	}
	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	if (existing.name === name) {
		// Repairs the hub label when an earlier rename saved the name first.
		yield* hub.renameServer({ serverId: existing.id, name })
		return toMetadata(existing)
	}
	if (
		yield* isIntegrationNameTaken({
			db: input.env.APP_DB,
			userId: input.userId,
			name,
		})
	) {
		return yield* Effect.fail(
			new McpCallerError(
				`An OAuth connection or MCP server named "${name}" already exists in this org. Pick another name.`,
			),
		)
	}
	const row = {
		...existing,
		name,
		updated_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
	} satisfies McpServerSettingRow
	const updated = yield* renameMcpServerSettingRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: existing.id,
		fromName: existing.name,
		toName: name,
		updatedAt: row.updated_at,
	})
	if (!updated) {
		return yield* Effect.fail(
			new McpCallerError(
				'The server changed while renaming it. Try the rename again.',
			),
		)
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	yield* hub.renameServer({ serverId: existing.id, name })
	return toMetadata(row)
})

export const deleteMcpServer = Effect.fn(
	'mcp-client.settings-service.deleteMcpServer',
)(function* (input: {
	env: Env
	userId: OwnerId
	id: string
	audit: OrgAuditWriter | null
}): Effect.fn.Return<boolean, unknown> {
	const existing = yield* getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) return false
	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	yield* hub.removeServer({ serverId: input.id })
	if ('COMMUNITY_ASSETS' in input.env && input.env.COMMUNITY_ASSETS) {
		yield* deleteMcpServerLogoAsset({
			env: input.env,
			logoKey: existing.logo_key,
		})
	}
	const deleted = yield* deleteMcpServerSettingRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	if (deleted) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, {
				orgId: input.userId,
				credential: {
					id: existing.id,
					kind: 'mcp-server',
					name: existing.name,
				},
				action: credentialAuditActions.deleted,
				details: { fields: [] },
			}),
		)
	}
	return deleted
})

/**
 * Save, replace, or remove (`client: null`) a server's pre-registered OAuth
 * client and restart authorization with it. The secret is sealed here and
 * only the sealed form reaches the hub, which is the one store for the
 * client; its snapshot carries the public client id.
 */
export const setMcpServerPreRegisteredOAuthClient = Effect.fn(
	'mcp-client.settings-service.setMcpServerPreRegisteredOAuthClient',
)(function* (input: {
	env: Env
	userId: OwnerId
	id: string
	callbackUrl: string
	personId?: string | null
	client: { clientId: string; clientSecret: string } | null
}): Effect.fn.Return<
	McpServerOAuthClientChange & { setting: McpServerSettingMetadata },
	unknown
> {
	const existing = yield* getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		return yield* Effect.fail(
			new McpCallerError(mcpServerSettingNotFoundMessage),
		)
	}
	const sealed = input.client
		? {
				clientId: input.client.clientId,
				sealedClientSecret: yield* legacy(
					'secrets.encryptMcpServerOAuthClientSecret',
					() =>
						encryptMcpServerOAuthClientSecret(
							input.env,
							input.client!.clientSecret,
							mcpServerOAuthClientSecretContext(existing.id),
						),
				),
			}
		: null
	const hub = createMcpClientHubClient({
		env: input.env,
		userId: input.userId,
	})
	const changeExit = yield* Effect.exit(
		hub.setPreRegisteredOAuthClient({
			serverId: existing.id,
			callbackUrl: input.callbackUrl,
			client: sealed,
			actor: mcpOAuthAttemptActorFromIds({
				ownerOrgId: input.userId,
				personId: input.personId,
			}),
		}),
	)
	if (Exit.isFailure(changeExit)) {
		return yield* Effect.fail(
			new Error(
				`Unable to update the OAuth client: ${getErrorMessage(Cause.squash(changeExit.cause))}`,
			),
		)
	}
	const change = changeExit.value
	if (change.changed) {
		yield* persistMcpServerLastErrorIfChanged({
			env: input.env,
			userId: input.userId,
			id: existing.id,
			state: change.connection.state,
			lastError: change.connection.lastError ?? null,
		})
	}
	return { ...change, setting: toMetadata(existing) }
})

export const getMcpServerSettingById = Effect.fn(
	'mcp-client.settings-service.getMcpServerSettingById',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
}): Effect.fn.Return<McpServerSettingMetadata | null, unknown> {
	const row = yield* getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	return row ? toMetadata(row) : null
})

export const setMcpServerUsage = Effect.fn(
	'mcp-client.settings-service.setMcpServerUsage',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	usageMode: McpServerUsageMode
	allowedPackageIds?: Array<string>
	audit: OrgAuditWriter | null
}): Effect.fn.Return<McpServerSettingMetadata, unknown> {
	const existing = yield* getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		return yield* Effect.fail(
			new McpCallerError(mcpServerSettingNotFoundMessage),
		)
	}
	const usageMode = normalizeMcpServerUsageMode(input.usageMode)
	const allowedPackageIds =
		usageMode === 'packages'
			? normalizeAllowedPackages(input.allowedPackageIds ?? [])
			: []
	const updated = yield* updateMcpServerSettingUsageRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
		usageMode,
		allowedPackageIds,
	})
	if (!updated) {
		return yield* Effect.fail(
			new McpCallerError(mcpServerSettingNotFoundMessage),
		)
	}
	invalidateEnabledMcpServerRefsCache({ userId: input.userId })
	const usageChange = allowedPackagesAuditChange({
		orgId: input.userId,
		credential: { id: existing.id, kind: 'mcp-server', name: existing.name },
		before: {
			usageMode: existing.usage_mode,
			allowedPackageIds: existing.allowedPackageIds,
		},
		after: { usageMode, allowedPackageIds },
	})
	if (usageChange) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, usageChange),
		)
	}
	return toMetadata({
		...existing,
		usage_mode: usageMode,
		allowedPackageIds,
		updated_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
	})
})

/**
 * Agent-facing package lock. See `planPackageLock`: the first lock applies,
 * widening an existing lock returns `approval_required` and changes nothing.
 * Owners add packages on the website through `setMcpServerUsage`.
 */
export const lockMcpServerToPackage = Effect.fn(
	'mcp-client.settings-service.lockMcpServerToPackage',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	packageId: string
	audit: OrgAuditWriter | null
}): Effect.fn.Return<
	{
		outcome: PackageLockOutcome
		server: McpServerSettingMetadata
		packageKodyId: string
	},
	unknown
> {
	const packageId = input.packageId.trim()
	if (!packageId) {
		return yield* Effect.fail(new McpCallerError('Package id is required.'))
	}
	const existing = yield* getMcpServerSettingRowById({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
	})
	if (!existing) {
		return yield* Effect.fail(
			new McpCallerError(mcpServerSettingNotFoundMessage),
		)
	}
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.userId,
				packageId,
			}),
	)
	if (!savedPackage) {
		return yield* Effect.fail(
			new McpCallerError('Saved package not found for this user.'),
		)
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
	const server = yield* setMcpServerUsage({
		env: input.env,
		userId: input.userId,
		id: input.id,
		usageMode: 'packages',
		allowedPackageIds: plan.allowedPackageIds,
		audit: input.audit,
	})
	return { outcome: 'locked', server, packageKodyId }
})

export const setMcpServerLastError = Effect.fn(
	'mcp-client.settings-service.setMcpServerLastError',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	lastError: McpServerLastError | null
}): Effect.fn.Return<boolean, unknown> {
	return yield* updateMcpServerSettingLastErrorRow({
		db: input.env.APP_DB,
		userId: input.userId,
		id: input.id,
		lastError: stringifyMcpServerLastError(input.lastError),
	})
})

export const persistMcpServerLastErrorIfChanged = Effect.fn(
	'mcp-client.settings-service.persistMcpServerLastErrorIfChanged',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	id: string
	state: string
	lastError: McpServerLastError | null
}): Effect.fn.Return<void> {
	yield* Effect.exit(
		Effect.gen(function* () {
			const existing = yield* getMcpServerSettingById({
				env: input.env,
				userId: input.userId,
				id: input.id,
			})
			if (!existing) return
			const lastError = input.lastError
			if (
				lastError &&
				input.state === 'ready' &&
				isMcpOAuthMissingRefreshGrantLastError(lastError)
			) {
				if (existing.lastError === lastError.message) return
				yield* setMcpServerLastError({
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
					yield* setMcpServerLastError({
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
			yield* setMcpServerLastError({
				env: input.env,
				userId: input.userId,
				id: input.id,
				lastError: input.lastError,
			})
		}),
	)
})
