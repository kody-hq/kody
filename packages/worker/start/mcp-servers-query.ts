import { createPageQuery } from './page-query.ts'
import { loadMcpServersPage } from '#start/server/account-collections'

type McpServersInput = {
	orgSlug: string
	serverId?: string
	packageId?: string
	packageName?: string
	hostedName?: string
	listingRevision?: number
}

export function mcpServersPageQuery(
	actorKey: string | null,
	input: McpServersInput,
) {
	// Only the browser uses the requested revision. The server always
	// supplies the current published listing by name.
	const { listingRevision, ...request } = input
	return createPageQuery(
		'loadMcpServersPage',
		({ signal }) => loadMcpServersPage({ data: request, signal }),
		{ staleTime: 60_000, freshAuthorization: Boolean(input.hostedName) },
	)(actorKey, {
		orgSlug: input.orgSlug,
		packageId: input.packageId,
		...(input.hostedName ? { hostedName: input.hostedName } : {}),
		// Neither an earlier listing nor a cached custom setup (including
		// a null lookup) may answer for a link from the current directory.
		...(listingRevision !== undefined ? { listingRevision } : {}),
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
