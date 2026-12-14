import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { getStaticRegistry } from '#worker/mcp/capabilities/registry.ts'
import {
	computeAppEntryCredentialNeeds,
	readStoredPublishedCredentialNeeds,
} from '#worker/credentials/credential-needs-closure.ts'
import { isPackageCredentialSuppliersEnabled } from '#worker/credentials/credential-suppliers-flag.ts'
import { computePackageCapabilitySet } from '#worker/package-capabilities/compute-package-capability-set.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { collectAppEntryReachableFiles } from '#worker/package-runtime/app-entry-import-graph.ts'
import { effectivePackageAppCapabilities } from '#worker/package-runtime/package-app-effective-capabilities.ts'
import { packageAppProfileNeeds } from '#worker/package-runtime/package-app-profile.ts'
import { scanPackageAppForProfile } from '#worker/package-runtime/package-app-profile-publish.ts'
import type { BundleArtifactDependency } from '#worker/package-runtime/published-runtime-artifacts.ts'

export async function computeProdPreviewGrantNeeds(input: {
	env: Env
	orgId: string
	packageId: string
	packageKodyId: string
	sourceId: string
	sourceCommit: string
	publisherId: string
	baseUrl: string
	entryPoint: string
	manifest: AuthoredPackageJson
	sourceFiles: Record<string, string>
	dependencies: Array<BundleArtifactDependency>
}) {
	const { env, orgId, baseUrl, dependencies, entryPoint, sourceFiles } = input
	const declared = effectivePackageAppCapabilities({
		manifest: input.manifest,
		dependencies,
	})
	const manifest = {
		...input.manifest,
		kody: {
			...input.manifest.kody,
			app: { ...input.manifest.kody.app, entry: entryPoint },
		},
	}
	const importNodesCache = new Map()
	const loadDependency = (dependency: BundleArtifactDependency) =>
		loadServingPackageSourceBySourceId({
			env,
			baseUrl,
			userId: orgId,
			sourceId: dependency.sourceId,
			commit: dependency.publishedCommit,
		})
	const computeReviewSet = async () => {
		const supplierSemanticsEnabled = await isPackageCredentialSuppliersEnabled({
			db: env.APP_DB,
			orgId,
		})
		const verifiedDependencies = await Promise.all(
			dependencies
				.filter((dependency) => dependency.transitive !== true)
				.map(async (dependency) => {
					const { needs } = await readStoredPublishedCredentialNeeds({
						env,
						sourceId: dependency.sourceId,
						publishedCommit: dependency.publishedCommit,
						supplierSemanticsEnabled,
						loadManifest: async () =>
							(await loadDependency(dependency)).manifest,
					})
					return {
						packageName: dependency.packageName ?? dependency.kodyId,
						needs,
					}
				}),
		)
		const reachable = await collectAppEntryReachableFiles({
			files: sourceFiles,
			manifest,
			importNodesCache,
		})
		const root = await computeAppEntryCredentialNeeds({
			env,
			userId: orgId,
			manifest,
			files: reachable?.reachableFiles ?? sourceFiles,
			importNodesCache,
			supplierSemanticsEnabled,
			verifiedDependencies,
		})
		if (root.conflicts.length) {
			throw new Error('Invalid credential declarations in the sealed preview.')
		}
		const computed = await computePackageCapabilitySet({
			env,
			ownerUserId: ownerIdFromStored(orgId),
			packageId: input.packageId,
			packageKodyId: input.packageKodyId,
			sourceId: input.sourceId,
			publishedCommit: input.sourceCommit,
			requestUrl: baseUrl,
			sourceFiles,
			rootManifest: manifest,
			rootCredentialNeeds: root.needs,
			bundledDependencies: dependencies,
			importNodesCache,
			actorPersonId: personIdFromStored(input.publisherId),
		})
		return { computed, credentialNeeds: root.needs }
	}
	const [scan, { computed, credentialNeeds }, registry] = await Promise.all([
		scanPackageAppForProfile({
			manifest: {
				...manifest,
				kody: {
					...manifest.kody,
					app: { ...manifest.kody.app, capabilities: declared },
				},
			},
			sourceFiles,
			appPackageId: input.packageId,
			importNodesCache,
			loadPackage: async (packageName) => {
				const dependency = dependencies.find(
					(candidate) => candidate.packageName === packageName,
				)
				if (!dependency?.packageId) return null
				const loaded = await loadDependency(dependency)
				return {
					id: dependency.packageId,
					files: loaded.files,
					manifest: loaded.manifest,
				}
			},
		}),
		computeReviewSet(),
		getStaticRegistry(),
	])
	const capabilityEntries = computed.capabilitySet.entries.filter(
		(entry) => entry.kind !== 'storage',
	)
	const review = {
		publisherId: input.publisherId,
		scan,
		needs: packageAppProfileNeeds({
			orgId,
			packageId: input.packageId,
			capabilities: scan.status === 'clean' ? scan.capabilities : declared,
			surfacePermissionOf: (name) =>
				registry.capabilityMap[name]?.orgPermission ?? null,
			capabilityEntries,
			importedPackages: dependencies.flatMap((dependency) =>
				dependency.packageId
					? [
							{
								packageId: dependency.packageId,
								label: dependency.packageName ?? dependency.kodyId,
							},
						]
					: [],
			),
		}),
		siteRole: declared.some(
			// raw-role-comparison: opt-out (site role, not an org role)
			(name) => registry.capabilityMap[name]?.requiredRole === 'admin',
		)
			? ('admin' as const)
			: null,
	}
	const profileNeeds = [...review.needs]
	for (const entry of capabilityEntries) {
		if (
			entry.kind !== 'credential' ||
			entry.credentialKind !== 'oauth' ||
			!entry.credentialId
		)
			continue
		review.needs.push({
			orgId,
			resourceType: 'credential',
			resourceId: entry.credentialId,
			permissions: ['integration:read'],
			label: `configuration for integration "${entry.name ?? entry.credentialId}"`,
		})
	}
	return {
		review,
		credentialNeeds,
		capabilitySet: computed.capabilitySet,
		profileNeeds,
	}
}
