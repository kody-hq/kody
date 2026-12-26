import { createPageQuery } from './page-query.ts'
import { loadIntegrationPlatformCatalog } from '#start/server/account-collections'

export const integrationCatalogQuery = createPageQuery(
	'loadIntegrationPlatformCatalog',
	loadIntegrationPlatformCatalog,
)
