import { buildPackageAppOpenPath } from '@kody-internal/shared/public-urls.ts'

export const adminInsightsPath = buildPackageAppOpenPath({
	username: 'kody-ops',
	kodyId: 'admin-insights',
})
