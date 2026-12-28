import { ambientStorageToPackageStorageCodemod } from './codemods/0001-ambient-storage-to-package-storage.ts'
import { staticFirstInvocationCodemod } from './codemods/0002-static-first-invocation.ts'
import { invokeObjectToSpecifierCodemod } from './codemods/0006-invoke-object-to-specifier.ts'
import { prefixPackagesInvokeSpecifiersCodemod } from './codemods/0007-prefix-packages-invoke-specifiers.ts'
import { packagesInvokeToStaticImportCodemod } from './codemods/0008-packages-invoke-to-static-import.ts'
import { ownerScopeFollowsRegistryCodemod } from './codemods/0011-owner-scope-follows-registry.ts'
import { explicitWebhookUrlSecretVerificationCodemod } from './codemods/0012-explicit-webhook-url-secret-verification.ts'
import { shortPackageAppSubdomainPathCodemod } from './codemods/0016-short-package-app-subdomain-path.ts'
import { detectPackageAppVisitorAuthorityCodemod } from './codemods/0017-detect-package-app-visitor-authority.ts'
import { declarePackageAppCapabilitiesCodemod } from './codemods/0018-declare-package-app-capabilities.ts'
import { detectPackageAppHostMigrationCodemod } from './codemods/0019-detect-package-app-host-migration.ts'
import { packageAppHostUrlsCodemod } from './codemods/0020-package-app-host-urls.ts'
import { detectForkUpstreamUpdatedSubscriptionCodemod } from './codemods/0021-detect-fork-upstream-updated-subscription.ts'
import { migrateLegacyCredentialsCodemod } from './codemods/0022-migrate-legacy-credentials.ts'
import { mcpToolsNamespaceCodemod } from './codemods/0023-mcp-tools-namespace.ts'
import type { PackageCodemod } from './types.ts'

const packageCodemods: Array<PackageCodemod> = [
	ambientStorageToPackageStorageCodemod,
	staticFirstInvocationCodemod,
	invokeObjectToSpecifierCodemod,
	prefixPackagesInvokeSpecifiersCodemod,
	packagesInvokeToStaticImportCodemod,
	ownerScopeFollowsRegistryCodemod,
	explicitWebhookUrlSecretVerificationCodemod,
	shortPackageAppSubdomainPathCodemod,
	detectPackageAppVisitorAuthorityCodemod,
	declarePackageAppCapabilitiesCodemod,
	detectPackageAppHostMigrationCodemod,
	packageAppHostUrlsCodemod,
	detectForkUpstreamUpdatedSubscriptionCodemod,
	migrateLegacyCredentialsCodemod,
	mcpToolsNamespaceCodemod,
]

const packageCodemodsById = new Map(
	packageCodemods.map((codemod) => [codemod.id, codemod]),
)

export function listPackageCodemods(): Array<{
	id: string
	description: string
}> {
	return packageCodemods.map((codemod) => ({
		id: codemod.id,
		description: codemod.description,
	}))
}

export function getPackageCodemodById(id: string): PackageCodemod | null {
	return packageCodemodsById.get(id) ?? null
}
