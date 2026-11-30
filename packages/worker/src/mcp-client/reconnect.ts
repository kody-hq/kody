import { withoutPersistedMcpSession } from './transport-session.ts'

export type McpVersionNegotiationMode = 'auto' | 'legacy'

/**
 * The SDK probe otherwise inherits the 60s request timeout. A silent probe
 * falls back to `initialize`, so keep it near the hub's 8s settle and 15s
 * discover budgets.
 */
export const mcpVersionProbeTimeoutMs = 10_000

export const outboundMcpVersionNegotiation = {
	mode: 'auto' as const,
	probe: { timeoutMs: mcpVersionProbeTimeoutMs },
}
export const legacyMcpVersionNegotiation = { mode: 'legacy' as const }

function versionNegotiationFor(
	mode: McpVersionNegotiationMode,
): typeof outboundMcpVersionNegotiation | typeof legacyMcpVersionNegotiation {
	return mode === 'legacy'
		? legacyMcpVersionNegotiation
		: outboundMcpVersionNegotiation
}

export function outboundMcpClientOptions<T extends object>(
	existing?: T,
	mode: McpVersionNegotiationMode = 'auto',
): T & {
	versionNegotiation:
		| typeof outboundMcpVersionNegotiation
		| typeof legacyMcpVersionNegotiation
} {
	return {
		...(existing ?? ({} as T)),
		versionNegotiation: versionNegotiationFor(mode),
	}
}

/**
 * Reconnect must not reuse a persisted session. A stored 2025 `sessionId`
 * skips `server/discover` and DELETEs on close; a stored `discoverResult`
 * is only a modern prior when it came from a fresh probe, which reconnect
 * does not have yet.
 *
 * Callers that already observed a modern-connect / catalog-timeout can pass
 * `legacy` for a same-server initialize handshake. User reconnect stays
 * `auto` so a later modern-capable server is probed again.
 */
export function reconnectMcpServerOptions<
	T extends {
		client?: object
		transport?: object
		discoverResult?: unknown
	},
>(
	existing?: T,
	mode: McpVersionNegotiationMode = 'auto',
): {
	client:
		| (T['client'] & object)
		| {
				versionNegotiation:
					| typeof outboundMcpVersionNegotiation
					| typeof legacyMcpVersionNegotiation
		  }
	transport: T['transport'] & object
} {
	return {
		client: outboundMcpClientOptions(existing?.client, mode),
		transport: withoutPersistedMcpSession(existing?.transport),
	}
}
