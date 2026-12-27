import { z } from 'zod'

/**
 * What a connected MCP server publishes on Kody's own /mcp endpoint. Each
 * kind is `all` (including later additions) or a list of exact prompt
 * names, resource URIs or URI templates. A missing kind publishes nothing.
 */
const exposureList = z.union([
	z.literal('all'),
	z.array(z.string().min(1).max(2048)).min(1).max(200),
])

export const mcpServerExposureSchema = z
	.object({
		prompts: exposureList.optional(),
		resources: exposureList.optional(),
		resourceTemplates: exposureList.optional(),
	})
	.strict()

export type McpServerExposure = z.infer<typeof mcpServerExposureSchema>

/** Stored value to exposure; anything unreadable publishes nothing. */
export function parseMcpServerExposure(
	value: unknown,
): McpServerExposure | null {
	if (typeof value !== 'string' || !value) return null
	try {
		const parsed = mcpServerExposureSchema.safeParse(JSON.parse(value))
		return parsed.success ? normalizeMcpServerExposure(parsed.data) : null
	} catch {
		return null
	}
}

/** Null when nothing is published. */
export function normalizeMcpServerExposure(
	exposure: McpServerExposure | null | undefined,
): McpServerExposure | null {
	if (!exposure) return null
	const next: McpServerExposure = {}
	for (const kind of ['prompts', 'resources', 'resourceTemplates'] as const) {
		const value = exposure[kind]
		if (value === 'all') next[kind] = 'all'
		else if (value?.length) next[kind] = [...new Set(value)]
	}
	return Object.keys(next).length > 0 ? next : null
}

export function isMcpExposed(
	exposure: McpServerExposure | null,
	kind: keyof McpServerExposure,
	id: string,
) {
	const value = exposure?.[kind]
	return value === 'all' || (Array.isArray(value) && value.includes(id))
}

const exposedUriPattern = /^kody\+([a-z0-9-]+)\+([A-Za-z][A-Za-z0-9+.-]*:.*)$/s
const uriSchemePattern = /^[A-Za-z][A-Za-z0-9+.-]*:/

/** `helpdesk` and `triage` to `helpdesk/triage`. */
export function exposedMcpName(serverName: string, name: string) {
	return `${serverName}/${name}`
}

/**
 * `tickets://42` on `helpdesk` to `kody+helpdesk+tickets://42`. Only the
 * scheme changes, so a URI template still expands. Null for a URI without
 * a scheme, which cannot be published.
 */
export function exposedMcpUri(serverName: string, uri: string) {
	return uriSchemePattern.test(uri) ? `kody+${serverName}+${uri}` : null
}

export function parseExposedMcpUri(uri: string) {
	const match = exposedUriPattern.exec(uri)
	return match ? { serverName: match[1]!, uri: match[2]! } : null
}
