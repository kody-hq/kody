import type { AccountPackageApproveCapabilitiesLoaderData } from './loader-data.ts'

type AppAccessGrant = NonNullable<
	AccountPackageApproveCapabilitiesLoaderData['entries'][number]['profileGrant']
>

export function describeCapabilityReviewAppAccess(grant?: AppAccessGrant) {
	if (!grant) return 'Access to a resource'
	if (
		grant.resourceType === 'credential' &&
		grant.permissions.length === 1 &&
		grant.permissions[0] === 'secret:use'
	)
		return 'Use the credential'
	return `${grant.permissions.join(', ')} on ${grant.resourceType}`
}
