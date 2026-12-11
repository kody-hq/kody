import { createPageQuery } from './page-query.ts'
import { loadPackagePreviews } from '#start/server/package-previews'

export const packagePreviewsPageQuery = createPageQuery(
	'loadPackagePreviews',
	loadPackagePreviews,
	{ freshAuthorization: true },
)
