import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgTransferStagingState } from '#worker/org-transfer/staging-state.ts'
import { mcpClientHubDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { mcpClientName } from './client-id-metadata.ts'
import { mcpConnectionEpisodeStorageKey } from './connection-episodes.ts'
import { mcpLegacyHandshakeStorageKey } from './legacy-handshake.ts'
import {
	mcpOAuthAttemptStorageKey,
	mcpOAuthAttemptVerifiedStorageKey,
} from './oauth-attempt.ts'
import {
	mcpOAuthRefreshGrantOmittedStorageKey,
	mcpOAuthRefreshTokenStorageKey,
	mcpOAuthTokenRecoveryStorageKey,
} from './oauth-token-recovery.ts'
import { mcpOAuthScopeLimitKey, mcpOAuthScopesSchema } from './oauth-scopes.ts'
import { mcpToolLimitKey, mcpAllowedToolsSchema } from './tool-limit.ts'
import { mcpPreRegisteredOAuthClientStorageKey } from './preregistered-oauth-client.ts'
import { mcpStaticTransportHeadersStorageKey } from './sealed-oauth-storage.ts'
import type { McpHubConnectResult } from './types.ts'

/**
 * One remote MCP server's hub state, moved between owners' hubs by the
 * operator org resource transfer. It carries OAuth tokens and client
 * registrations, so it only ever travels Durable Object to worker to Durable
 * Object: never returned, logged, or persisted elsewhere.
 */
export type McpHubServerTransfer = {
	/** Older exporters omit this field. A current sender explicitly reports absent limits. */
	permissions?: McpTransferPermissions
	row: {
		id: string
		name: string
		server_url: string
		client_id: string | null
		auth_url: string | null
		callback_url: string
		server_options: string | null
	}
	entries: Array<[key: string, value: unknown]>
}

type McpTransferPermissions = {
	oauthScopes: Array<string> | null
	allowedTools: Array<string> | null
}

export function mcpTransferPermissions(
	serverId: string,
	values: ReadonlyMap<string, unknown>,
): McpTransferPermissions {
	const scopes = values.get(mcpOAuthScopeLimitKey(serverId))
	const tools = values.get(mcpToolLimitKey(serverId))
	const oauthScopes =
		scopes === undefined ? null : mcpOAuthScopesSchema.safeParse(scopes).data
	const allowedTools =
		tools === undefined ? null : mcpAllowedToolsSchema.safeParse(tools).data
	if (oauthScopes === undefined || allowedTools === undefined)
		throw new Error('Cannot transfer invalid MCP permissions.')
	return { oauthScopes, allowedTools }
}

export function assertMcpTransferPermissions(
	expected: McpTransferPermissions | undefined,
	actual: McpTransferPermissions,
) {
	if (
		!expected ||
		JSON.stringify(expected.oauthScopes) !==
			JSON.stringify(actual.oauthScopes) ||
		JSON.stringify(expected.allowedTools) !==
			JSON.stringify(actual.allowedTools)
	)
		throw new Error(
			'Cannot verify MCP permissions. Retry with compatible hubs.',
		)
}

export type McpHubServerImportResult =
	| { ok: true }
	| { ok: false; reason: 'already_registered' | 'foreign_storage_key' }

export type McpClientHubTransferStub = {
	listServerIdsForTransfer(): Promise<Array<string>>
	exportServerForTransfer(input: {
		serverId: string
	}): Promise<McpHubServerTransfer | null>
	importServerForTransfer(
		input: McpHubServerTransfer,
	): Promise<McpHubServerImportResult>
	discardTransferredServer(input: { serverId: string }): Promise<void>
	// A distinct RPC pair prevents an older hub ignoring the stage ID.
	stageServerForTransfer(input: {
		transferId: string
		stageId: string
		transfer: McpHubServerTransfer
	}): Promise<McpHubServerImportResult>
	discardServerTransferStage(input: {
		serverId: string
		stageId: string
	}): Promise<void>
	connectTransferredServer(input: {
		serverId: string
	}): Promise<McpHubConnectResult>
	removeServerForTransfer(input: { serverId: string }): Promise<void>
}

/**
 * An imported server waits here, outside `cf_agents_mcp_servers`, until the
 * transfer commits: the SDK restores and dials every row in that table, and
 * dialing can rotate OAuth tokens the source still holds.
 */
export type McpHubStagedServer = {
	/** Only stages written before permission limits were supported omit this. */
	permissions?: McpTransferPermissions
	/** Absent on earlier imports and personal-org conversions. */
	transferId?: string
	stageId?: string
	row: McpHubServerTransfer['row']
	keys: Array<string>
}

/** Read the retained decision even after the janitor has finished cleanup. */
export async function mcpServerTransferStates(
	db: D1Database,
	ownerId: string | undefined,
	ids: Array<string | undefined>,
) {
	const transferIds = new Set(ids.filter((id) => id !== undefined))
	const states = new Map<string, OrgTransferStagingState>()
	if (!transferIds.size) return states
	if (!ownerId) throw new Error('MCP client hub owner is unknown.')
	const { results } = await db
		.prepare(
			`SELECT transfer_id, state FROM org_transfer_staging
			 WHERE target_owner_id = ? AND transfer_id IN (SELECT value FROM json_each(?))`,
		)
		.bind(ownerId, JSON.stringify([...transferIds]))
		.all<{ transfer_id: string; state: OrgTransferStagingState }>()
	for (const row of results) states.set(row.transfer_id, row.state)
	return states
}

export const mcpTransferStagingStoragePrefix = '/kody-transfer-staging/'

export function mcpTransferStagingStorageKey(serverId: string) {
	return `${mcpTransferStagingStoragePrefix}${serverId}`
}

export function mcpClientHubTransferStub(input: {
	env: Pick<Env, 'MCP_CLIENT_HUB'>
	userId: OwnerId
}): McpClientHubTransferStub {
	const namespace = input.env.MCP_CLIENT_HUB
	return namespace.get(
		namespace.idFromName(mcpClientHubDurableObjectName(input.userId)),
	) as unknown as McpClientHubTransferStub
}

/** Agents SDK OAuth provider keys for one server (tokens, client info, PKCE). */
export function mcpServerOAuthStoragePrefix(serverId: string) {
	return `/${mcpClientName}/${serverId}/`
}

/** True when an import carries a key that does not belong to its server. */
export function hasForeignTransferStorageKey(transfer: McpHubServerTransfer) {
	const prefix = mcpServerOAuthStoragePrefix(transfer.row.id)
	const sidecars = new Set(mcpServerSidecarStorageKeys(transfer.row.id))
	return transfer.entries.some(
		([key]) => !key.startsWith(prefix) && !sidecars.has(key),
	)
}

/** Kody's own per-server hub keys outside the SDK prefix. */
export function mcpServerSidecarStorageKeys(serverId: string) {
	return [
		mcpConnectionEpisodeStorageKey(serverId),
		mcpLegacyHandshakeStorageKey(serverId),
		mcpOAuthTokenRecoveryStorageKey(serverId),
		mcpOAuthRefreshTokenStorageKey(serverId),
		mcpOAuthRefreshGrantOmittedStorageKey(serverId),
		mcpPreRegisteredOAuthClientStorageKey(serverId),
		mcpOAuthScopeLimitKey(serverId),
		mcpToolLimitKey(serverId),
		mcpOAuthAttemptStorageKey(serverId),
		mcpOAuthAttemptVerifiedStorageKey(serverId),
		mcpStaticTransportHeadersStorageKey(serverId),
	]
}
