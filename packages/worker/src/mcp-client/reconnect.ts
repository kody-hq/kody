import { withoutPersistedMcpSession } from './transport-session.ts'

export type McpVersionNegotiationMode = 'auto' | 'legacy'

/**
 * Deadline for `server/discover` version negotiation, separate from the SDK
 * request timeout. A silent auto-mode probe lets the hub retry with
 * `initialize`.
 */
const mcpVersionProbeTimeoutMs = 10_000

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
	const transport = withoutPersistedMcpSession(
		existing?.transport,
	) as T['transport'] & {
		fetch?: typeof fetch
		authProvider?: { coalesceFetch?: typeof fetch }
	}
	// The managed wrapper captures the old redirect URI and discovery. Let
	// the replacement provider bind its own, preserving custom transports.
	if (
		transport.fetch &&
		transport.fetch === transport.authProvider?.coalesceFetch
	) {
		delete transport.fetch
	}
	return {
		client: outboundMcpClientOptions(existing?.client, mode),
		transport,
	}
}
