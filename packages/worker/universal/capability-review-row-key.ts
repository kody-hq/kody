import type { AccountPackageApproveCapabilitiesLoaderData } from './loader-data.ts'

export function capabilityReviewRowKey(
	entry: AccountPackageApproveCapabilitiesLoaderData['entries'][number],
) {
	switch (entry.kind) {
		case 'credential': {
			const id = entry.credentialId ?? entry.name ?? ''
			return entry.ownerCredentialForVisitors
				? `credential:${id}:visitors:${entry.needKey ?? ''}`
				: `credential:${id}`
		}
		case 'storage':
			return `storage:${entry.storageId ?? ''}`
		case 'profile-grant':
			return `app:${entry.profileGrant?.resourceType ?? ''}:${entry.profileGrant?.resourceId ?? ''}`
		case 'realtime':
			return 'realtime'
	}
}
