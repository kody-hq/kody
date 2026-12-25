import { createPageQuery } from './page-query.ts'
import { loadMcpServersPage } from '#start/server/account-collections'

type McpServersInput = {
	orgSlug: string
	serverId?: string
	packageId?: string
	packageName?: string
	hostedName?: string
}

export function mcpServersPageQuery(
	actorKey: string | null,
	input: McpServersInput,
) {
	// Row selection and the approval's fallback label only affect the URL and UI.
	// Keep the full input for server redirects on a cache miss.
	return createPageQuery(
		'loadMcpServersPage',
		({ signal }) => loadMcpServersPage({ data: input, signal }),
		{ staleTime: 60_000 },
	)(actorKey, {
		orgSlug: input.orgSlug,
		packageId: input.packageId,
		...(input.hostedName ? { hostedName: input.hostedName } : {}),
	})
}

export const mcpServersStatusQuery = createPageQuery(
	'loadMcpServersPage',
	({
		data,
		signal,
	}: {
		data: { orgSlug: string; includeStatus: true }
		signal: AbortSignal
	}) => loadMcpServersPage({ data, signal }),
	{ staleTime: 60_000 },
)
