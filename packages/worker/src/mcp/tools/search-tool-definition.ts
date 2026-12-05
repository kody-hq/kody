import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

import { maxBatchEntityRefs } from './search-constants.ts'
import type { StructuredContentFromFields } from './mcp-tool-output.ts'
import {
	conversationIdInputField,
	memoryContextInputField,
} from './tool-call-context.ts'

export const searchTool = {
	name: 'search',
	title: 'Search catalog',
	description: `
Find capabilities, guides, saved packages, integrations, MCP servers, and secret references (metadata only) before \`execute\`. Search with a short task phrase; an empty or broad query gives you domains to narrow by. Unscoped results show connected servers, not every tool. Prefer a matching package export over its parent hit.

Open \`entity\` detail if the hit does not already include it. Use one ref or an array of up to 10; only the first colon separates type and ID. Discover remote tools with \`mcp-server:{name}\`, then call \`kody.mcp["name"].tool_name(args)\`. Guide detail may return a contents list instead of the whole guide. A package fragment that matches an export opens that export before looking for a file.

Example arguments:
- \`{ "query": "send a message" }\` or \`{ "query": "send a message", "domain": "email" }\`
- \`{}\` or \`{ "domain": "jobs" }\`
- \`{ "entity": "guide:package_authoring" }\` (add \`#{slug}\` or \`#L165-L180\`)
- \`{ "entity": "package:{id}#{subpath}" }\` or \`{ "entity": "package:{id}#README.md#heading" }\`

https://raw.githubusercontent.com/kody-hq/kody/main/docs/use/search.md
	`.trim(),
	annotations: {
		readOnlyHint: true,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: false,
	} satisfies ToolAnnotations,
} as const

export const searchToolInputSchema = {
	query: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Natural language description, or a scoped `@owner/leaf` name, current-origin account package URL, owner-matching hosted package URL, or an exact saved-package UUID (`package_id`) when the name is not known.',
		),
	entity: z
		.union([
			z.string().min(1),
			z.array(z.string().min(1)).min(1).max(maxBatchEntityRefs),
		])
		.optional()
		.describe(
			'Optional exact entity reference "{type}:{id}" (capability, guide, integration, mcp-server, package, or secret), or an array of refs to batch related detail lookups. Guide refs accept "#{heading}" or a line anchor "#L165" / "#L165-L180". Package refs accept "#{subpath}" to open one export contract (leading "./" is optional), or "#{path}" / "#{path}#L165" / "#{path}#heading" to open one file. A fragment that matches an export subpath still opens that export. Use "mcp-server:{name}" to list tools on a connected MCP server.',
		),
	domain: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Optional capability domain id (for example "email" or "mcp:linear"). With "query", ranks only that domain\'s capabilities; without "query", lists the domain\'s capabilities.',
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(100)
		.optional()
		.describe('Number of ranked results to return. Defaults to 15.'),
	maxResponseSize: z
		.number()
		.int()
		.min(1)
		.optional()
		.describe(
			'Ranked search text budget before trimming low-ranked results. When omitted, ranked results get 4000 and exact-match detail gets its own 8000. When set, exact-match detail counts toward it.',
		),
	conversationId: conversationIdInputField,
	memoryContext: memoryContextInputField,
	includeHiddenPackages: z
		.boolean()
		.optional()
		.describe(
			'Include hidden packages in search results (hidden packages are excluded by default).',
		),
}

/**
 * Advertised MCP output schema for the search tool's `structuredContent`
 * envelope. This record is the single source of truth for tools/list JSON
 * Schema and {@link SearchToolStructuredContent}. Keep every top-level key
 * the runner emits here — strict clients reject undeclared fields
 * (`additionalProperties: false`). Compound values stay `z.unknown()` so
 * server-side Zod validation never rejects a real response; mode-specific
 * payload shapes stay in the tool description and docs.
 */
export const searchToolOutputSchema = {
	conversationId: z
		.string()
		.optional()
		.describe(
			'Tool conversation id; pass it back on subsequent search/execute calls.',
		),
	timing: z
		.unknown()
		.optional()
		.describe(
			'Server-side timing: startedAt, endedAt, durationMs, optional serverTiming phases.',
		),
	result: z
		.unknown()
		.optional()
		.describe(
			'Mode-specific structured payload: ranked matches with telemetry, domain browse listing, entity detail, or entity-batch results.',
		),
	guides: z
		.unknown()
		.optional()
		.describe(
			"Entity batches with several refs to one guide: that guide's description and sections, sent once and keyed by `guide:{id}`. Those entries carry `guideMetadataRef` instead of their own copy.",
		),
	error: z
		.string()
		.optional()
		.describe('Error summary when the search failed (isError is set).'),
	entitlement: z
		.unknown()
		.optional()
		.describe(
			'Focused plan-limit or quota fields when a call is denied. Omitted from ordinary successes.',
		),
	rateLimit: z
		.unknown()
		.optional()
		.describe(
			'Abuse rate-limit fields when search is refused (code, window, retryAfterSeconds, limit, plan). Omitted otherwise.',
		),
}

export type SearchToolStructuredContent = StructuredContentFromFields<
	typeof searchToolOutputSchema
>

export type SearchToolArgs = {
	query?: string
	entity?: string | Array<string>
	domain?: string
	limit?: number
	maxResponseSize?: number
	conversationId?: string
	memoryContext?: z.infer<typeof memoryContextInputField>
	includeHiddenPackages?: boolean
}
