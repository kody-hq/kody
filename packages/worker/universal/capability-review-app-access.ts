import type { AccountPackageApproveCapabilitiesLoaderData } from './loader-data.ts'

type AppAccessGrant = NonNullable<
	AccountPackageApproveCapabilitiesLoaderData['entries'][number]['profileGrant']
>

export function describeCapabilityReviewAppAccess(grant?: AppAccessGrant) {
	if (!grant) return 'The app has access to a resource'
	if (
		grant.resourceType === 'credential' &&
		grant.permissions.length === 1 &&
		grant.permissions[0] === 'secret:use'
	)
		return 'The app can use this credential while its publisher has access'
	return `The app has these permissions while its publisher has access: ${grant.permissions.join(', ')} on ${grant.resourceType}`
}
