export type McpServerRef = {
	serverId: string
	name: string
}

/**
 * How Kody identifies itself to an MCP server's authorization server: a
 * Client ID Metadata Document URL, a Dynamic Client Registration, or the
 * pre-registered client an admin saved on the server's settings page.
 */
export type McpOAuthClientMode = 'cimd' | 'dcr' | 'pre-registered'

/** Only public permission names verified against this connection's request. */
export type McpOAuthScopeSummary = {
	requested: Array<string>
	granted: Array<string> | null
}

export const mcpServerNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

/** Upper bound for static Authorization header values stored for MCP clients. */
export const mcpServerBearerTokenMaxLength = 8_192

const authorizationSchemePattern = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+\s+\S/

export function normalizeMcpServerName(name: string): string {
	return name.trim().toLowerCase()
}

export function isValidMcpServerName(name: string): boolean {
	return mcpServerNamePattern.test(normalizeMcpServerName(name))
}

const loopbackHostnames = new Set(['localhost', '127.0.0.1', '[::1]'])
const posthogMcpEndpoint = 'https://mcp.posthog.com/mcp'

/**
 * Rewrite a few documented vendor roots that are not MCP endpoints.
 * PostHog's site origin 302s to docs; the resource is `/mcp`.
 */
export function normalizeKnownMcpServerUrl(url: string): string {
	const trimmed = url.trim()
	try {
		const parsed = new URL(trimmed)
		if (
			parsed.protocol === 'https:' &&
			parsed.hostname === 'mcp.posthog.com' &&
			(parsed.pathname === '' || parsed.pathname === '/') &&
			parsed.search === '' &&
			parsed.hash === ''
		) {
			return posthogMcpEndpoint
		}
	} catch {
		return trimmed
	}
	return trimmed
}

/**
 * Remote MCP servers must be reachable over HTTP(S). Plain HTTP is only
 * allowed for loopback hosts so local development against a mock server works;
 * anything else must use HTTPS. Private/internal addresses are refused here
 * with the same ranges the Agents SDK MCP client blocks at connect time, so the
 * caller gets a validation error instead of a failed connection.
 */
const blockedHostnames = new Set([
	'0.0.0.0',
	'[::]',
	'metadata.google.internal',
])

function isPrivateIpv4(octets: Array<number>) {
	const [a = -1, b = -1] = octets
	return (
		a === 10 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 169 && b === 254) ||
		a === 0
	)
}

function readIpv4Octets(host: string) {
	const parts = host.split('.')
	if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) {
		return null
	}
	return parts.map(Number)
}

function isPrivateIpv6(address: string) {
	if (address.startsWith('fc') || address.startsWith('fd')) return true
	if (/^fe[89ab][0-9a-f]/.test(address)) return true
	if (!address.startsWith('::ffff:')) return false
	const mapped = address.slice('::ffff:'.length)
	const dotted = readIpv4Octets(mapped)
	if (dotted) return isPrivateIpv4(dotted)
	const hex = mapped.split(':')
	if (hex.length !== 2) return false
	const hi = Number.parseInt(hex[0] ?? '', 16)
	const lo = Number.parseInt(hex[1] ?? '', 16)
	return isPrivateIpv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255])
}

function isPrivateOrInternalHostname(hostname: string) {
	if (blockedHostnames.has(hostname)) return true
	const ipv4 = readIpv4Octets(hostname)
	if (ipv4) return isPrivateIpv4(ipv4)
	if (hostname.startsWith('[') && hostname.endsWith(']')) {
		return isPrivateIpv6(hostname.slice(1, -1).toLowerCase())
	}
	return false
}

export function validateMcpServerUrl(url: string): {
	ok: boolean
	url?: string
	error?: string
} {
	const trimmed = normalizeKnownMcpServerUrl(url)
	if (!trimmed) {
		return { ok: false, error: 'Server URL is required.' }
	}
	let parsed: URL
	try {
		parsed = new URL(trimmed)
	} catch {
		return { ok: false, error: 'Server URL must be a valid absolute URL.' }
	}
	if (isPrivateOrInternalHostname(parsed.hostname)) {
		return {
			ok: false,
			error:
				'Server URL must not point to a private or internal address. MCP client connections to private/internal addresses are not allowed.',
		}
	}
	if (parsed.protocol === 'https:') {
		return { ok: true, url: parsed.toString() }
	}
	if (parsed.protocol === 'http:' && loopbackHostnames.has(parsed.hostname)) {
		return { ok: true, url: parsed.toString() }
	}
	return {
		ok: false,
		error:
			'Server URL must use https (plain http is only allowed for localhost).',
	}
}

/**
 * Normalize an optional static MCP Authorization credential.
 *
 * Empty input means no header. Accepts:
 * - bare tokens → `Bearer <token>`
 * - scheme-prefixed values (`Bearer …`, `token …`) kept as-is
 * - full header pastes (`Authorization: Bearer …`) with the header name stripped
 *
 * The result is suitable for an `Authorization` request header on every MCP
 * client request.
 */
export function normalizeMcpServerBearerToken(
	token: string | null | undefined,
): {
	ok: boolean
	authorization?: string
	error?: string
} {
	if (token == null) {
		return { ok: true }
	}
	let trimmed = token.trim()
	if (!trimmed) {
		return { ok: true }
	}
	const authorizationHeaderPrefix = /^authorization\s*:\s*/i
	if (authorizationHeaderPrefix.test(trimmed)) {
		trimmed = trimmed.replace(authorizationHeaderPrefix, '').trim()
	}
	if (!trimmed) {
		return {
			ok: false,
			error: 'Bearer token is required when Authorization is provided.',
		}
	}
	if (trimmed.length > mcpServerBearerTokenMaxLength) {
		return {
			ok: false,
			error: `Bearer token must be at most ${mcpServerBearerTokenMaxLength} characters.`,
		}
	}
	const authorization = authorizationSchemePattern.test(trimmed)
		? trimmed
		: `Bearer ${trimmed}`
	return { ok: true, authorization }
}

/**
 * Build the durable transport headers map for a normalized Authorization
 * value, or `undefined` when no static auth header should be sent.
 */
export function mcpServerAuthorizationHeaders(
	authorization: string | undefined,
): Record<string, string> | undefined {
	if (!authorization) return undefined
	return { Authorization: authorization }
}
