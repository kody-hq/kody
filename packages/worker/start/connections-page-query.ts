import { loadConnectionsPage } from '#start/server/account-collections'
import { createPageQuery } from './page-query.ts'

export const connectionsPageQuery = createPageQuery(
	'loadConnectionsPage',
	loadConnectionsPage,
	{ staleTime: 60_000 },
)
