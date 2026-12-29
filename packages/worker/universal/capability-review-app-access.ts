import type { AccountPackageApproveCapabilitiesLoaderData } from './loader-data.ts'

type AppAccessGrant = NonNullable<
	AccountPackageApproveCapabilitiesLoaderData['entries'][number]['profileGrant']
>

const packageAppFolderNoun = 'Kody Files folder'
const packageAppFolderRequestVerb = 'Requests read access to'

export function packageAppFolderLabel(id: string, name?: string) {
	return name
		? `${packageAppFolderNoun} "${name}" (${id})`
		: `${packageAppFolderNoun} ${id}`
}

export const packageAppFolderApprovalReasonPrefix = `${packageAppFolderRequestVerb} ${packageAppFolderNoun} `

export function packageAppFolderApprovalReason(id: string, name?: string) {
	return `${packageAppFolderRequestVerb} ${packageAppFolderLabel(id, name)}, including files added later and descendants that inherit access. An org owner must approve it.`
}

export function describeCapabilityReviewAppAccess(
	grant?: AppAccessGrant,
	name?: string,
) {
	if (!grant) return 'The app has access to a resource'
	if (
		grant.resourceType === 'file' &&
		grant.permissions.includes('file:read')
	) {
		return `The app can read ${packageAppFolderLabel(grant.resourceId, name)}, including files added later and descendants that inherit access, while its publisher has access`
	}
	if (
		grant.resourceType === 'credential' &&
		grant.permissions.length === 1 &&
		grant.permissions[0] === 'secret:use'
	)
		return 'The app can use this credential while its publisher has access'
	return `The app has these permissions while its publisher has access: ${grant.permissions.join(', ')} on ${grant.resourceType}`
}
