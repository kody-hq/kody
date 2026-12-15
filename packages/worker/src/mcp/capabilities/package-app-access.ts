import type { Capability } from './types.ts'

export type PackageAppCapabilityAccess = Pick<
	Capability,
	| 'domain'
	| 'readOnly'
	| 'contextRuns'
	| 'requiredRole'
	| 'requiredPermission'
	| 'featureFlag'
>

export function assertPackageAppProdPreviewAccess(
	capability: PackageAppCapabilityAccess,
) {
	if (
		capability.domain === 'storage' ||
		(!capability.readOnly &&
			(capability.contextRuns === 'deny' ||
				[
					'admin',
					'apps',
					'coding',
					'community',
					'jobs',
					'packages',
					'repo',
					'webhooks',
				].includes(capability.domain)))
	) {
		throw new Error('This production operation is unavailable in previews.')
	}
}
