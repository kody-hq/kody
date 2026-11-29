import { isRecord } from '@kody-internal/shared/is-record.ts'
import { parseJsonWithFallback } from '@kody-internal/shared/json-parsing.ts'
import {
	classifyPersistedMcpSession,
	shouldPersistLegacyMcpSession,
} from './probe-outcome.ts'
import { shouldKeepPersistedLegacyHandshake } from './legacy-handshake.ts'
import { outboundMcpClientOptions } from './reconnect.ts'
import {
	isFreshModernDiscoverResult,
	type PersistedMcpServerOptions,
	type PersistedMcpTransport,
	withoutPersistedMcpSession,
} from './transport-session.ts'

export function sanitizePersistedMcpServerOptions(
	options: PersistedMcpServerOptions,
	input?: {
		serverId?: string
		keepLegacyHandshakeIds?: ReadonlySet<string>
	},
): PersistedMcpServerOptions {
	const discoverResult = isFreshModernDiscoverResult(options.discoverResult)
		? options.discoverResult
		: undefined
	const keepLegacySession = shouldPersistLegacyMcpSession(
		classifyPersistedMcpSession(options),
	)
	const keepCatalogTimeoutLegacy =
		input?.serverId != null &&
		shouldKeepPersistedLegacyHandshake({
			serverId: input.serverId,
			keepLegacyHandshakeIds: input.keepLegacyHandshakeIds,
		})
	const transport = withoutPersistedMcpSession(options.transport, {
		keepModernProtocolVersion: discoverResult !== undefined,
	})
	if (!keepLegacySession) {
		delete transport.sessionId
		if (discoverResult === undefined) {
			delete transport.protocolVersion
		}
	}
	const next: PersistedMcpServerOptions = {
		...options,
		client: outboundMcpClientOptions(
			options.client,
			keepCatalogTimeoutLegacy ? 'legacy' : 'auto',
		),
		transport,
	}
	if (discoverResult !== undefined) {
		next.discoverResult = discoverResult
	} else {
		delete next.discoverResult
	}
	return next
}

export function parsePersistedMcpServerOptions(
	value: unknown,
): PersistedMcpServerOptions | null {
	if (typeof value !== 'string' || value.length === 0) return null
	const parsed = parseJsonWithFallback<unknown>(value, null)
	if (!isRecord(parsed)) return null
	const transport = parsed.transport
	return {
		...parsed,
		...(isRecord(transport)
			? { transport: transport as PersistedMcpTransport }
			: {}),
	}
}

/**
 * Drop stale 2025 session ids from the Agents SDK table before
 * `restoreConnectionsFromStorage`. A stored 2025-11-25 session skips the
 * modern probe and DELETEs on close against modern-only servers.
 */
export function sanitizeStoredMcpSessions(
	storage: {
		sql: { exec: (query: string, ...bindings: Array<unknown>) => unknown }
	},
	input?: { keepLegacyHandshakeIds?: ReadonlySet<string> },
) {
	const rows = [
		...asRows(
			storage.sql.exec('SELECT id, server_options FROM cf_agents_mcp_servers'),
		),
	]
	for (const row of rows) {
		const parsed = parsePersistedMcpServerOptions(row.server_options)
		if (!parsed) continue
		const sanitized = sanitizePersistedMcpServerOptions(parsed, {
			serverId: row.id,
			keepLegacyHandshakeIds: input?.keepLegacyHandshakeIds,
		})
		if (JSON.stringify(sanitized) === JSON.stringify(parsed)) continue
		storage.sql.exec(
			'UPDATE cf_agents_mcp_servers SET server_options = ? WHERE id = ?',
			JSON.stringify(sanitized),
			row.id,
		)
	}
}

function asRows(value: unknown): Array<{
	id: string
	server_options: string | null
}> {
	if (!isIterable(value)) return []
	return [...value].flatMap((row) => {
		if (!isRecord(row) || typeof row.id !== 'string') return []
		return [
			{
				id: row.id,
				server_options:
					typeof row.server_options === 'string' ? row.server_options : null,
			},
		]
	})
}

function isIterable(value: unknown): value is Iterable<unknown> {
	return (
		typeof value === 'object' &&
		value !== null &&
		Symbol.iterator in value &&
		typeof value[Symbol.iterator] === 'function'
	)
}
