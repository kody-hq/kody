import type { PackageContextOptions } from '#mcp/run-kody-registry.ts'
import type { BundleArtifactDependency } from './published-runtime-artifacts.ts'

export function collectPackageStorageGrantIds(input: {
	packageContext: PackageContextOptions
	dependencies: Array<BundleArtifactDependency>
	dynamicDependencyPackageIds: Array<string>
}): ReadonlySet<string> {
	const grantedPackageIds = new Set<string>()
	if (input.packageContext?.packageId) {
		grantedPackageIds.add(input.packageContext.packageId)
	}
	for (const dependency of input.dependencies) {
		if (dependency.packageId) {
			grantedPackageIds.add(dependency.packageId)
		}
	}
	for (const packageId of input.dynamicDependencyPackageIds) {
		grantedPackageIds.add(packageId)
	}
	return grantedPackageIds
}
