import { z } from 'zod'

// MCP tool names are case-sensitive. Do not interpret patterns, aliases or
// annotations such as readOnlyHint as a grant of access.
export const mcpAllowedToolsSchema = z
	.array(z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/))
	.min(1)
	.max(80)
	.refine(
		(names) =>
			new Set(names).size === names.length && names.join(' ').length <= 4000,
		'Use distinct tool names up to 4,000 characters in total.',
	)

export const mcpToolLimitPrefix = 'mcp-tool-limit/'

export function mcpToolLimitKey(serverId: string) {
	return mcpToolLimitPrefix + serverId
}

// Absent keys belong to connections without a tool limit. If a saved list is
// unreadable, preserve the restriction and deny every tool for this server.
export function restoredMcpToolLimit(value: unknown): ReadonlySet<string> {
	return new Set(mcpAllowedToolsSchema.safeParse(value).data ?? [])
}
