import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { resolveDeclaredCredentialNeed } from '#worker/credentials/resolve-declared-credential-need.ts'
import {
	loadPackageAppProfileGrantNeeds,
	loadPackageAppProfileSiteRoleNeed,
} from '#worker/package-runtime/package-app-profile.ts'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { listSecrets } from '#worker/secrets/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	listUsableCredentials,
	listOrgPackageBoundCredentials,
	listOrgReachableCredentials,
	liveUsableCredentials,
	resolveNeedCandidates,
	type UsableCredential,
} from '#worker/credentials/credential-candidates.ts'
import { loadAllCredentialMappingsForPackage } from '#worker/credentials/credential-mappings.ts'
import {
	computeAppEntryCredentialNeeds,
	loadPublishedCredentialNeeds,
	packageSourceFiles,
} from '#worker/credentials/credential-needs-closure.ts'
import {
	ownManifestCredentialNeeds,
	savedCredentialNeeds,
	type CredentialNeed,
} from '#worker/credentials/credential-needs.ts'
import { getPackageAppAnonymousRealtimeMode } from '#worker/package-registry/manifest.ts'
import { getSavedPackageByName } from '#worker/package-registry/repo.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import {
	declaredAppReadFolders,
	listKodyPackageDependencyNames,
	type AuthoredPackageJson,
} from '#worker/package-registry/types.ts'
import { loadPackageAppReadFolders } from '#worker/package-runtime/package-app-folders.ts'
import {
	collectPackageAppsReachableFiles,
	resolveAppEntryKodyDependenciesWithFiles,
	resolveNonAppPackageStaticKodyDependencies,
} from '#worker/package-runtime/app-entry-import-graph.ts'
import type { ModuleImportNodesCache } from '#worker/package-runtime/import-specifiers.ts'
import { servingArtifactCommitForSource } from '#worker/repo/serving-commit.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { listPublishedBundleArtifactsBySourceId } from '#worker/repo/published-bundle-artifacts-repo.ts'
import {
	readPublishedSourceSnapshot,
	type BundleArtifactDependency,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { RequestedProfileGrant } from '#worker/profiles/rules.ts'
import {
	buildCapabilitySet,
	type CapabilitySet,
	type CapabilitySetEntry,
} from './capability-set.ts'
import {
	canonicalizeDependencySnapshot,
	emptyDependencySnapshot,
	type PackageDependencySnapshot,
} from './dependency-snapshot.ts'
import {
	publishedPackageUsesStorage,
	sourceFilesPackageStorageAccess,
	type PackageStorageAccess,
} from './package-storage-use.ts'
import {
	declaresAny,
	selfPublishCapabilityManifestFields,
	type SelfPublishCapabilityManifestField,
} from './self-publish-blocker-detail.ts'

/**
 * Closure needs win for keys they already list, except `ownerCredentialForVisitors`:
 * the live published manifest may turn that on after a stored closure was written
 * without it. Prefer the live opt-in so the capability fingerprint and approval
 * page always see visitor sharing when the package declares it.
 */
export function mergeOwnNeedsOntoClosure(input: {
	closure: ReadonlyArray<CredentialNeed> | undefined
	own: ReadonlyArray<CredentialNeed>
}): Array<CredentialNeed> {
	if (!input.closure || input.closure.length === 0) return [...input.own]
	const byKey = new Map(input.closure.map((need) => [need.key, need]))
	for (const need of input.own) {
		const existing = byKey.get(need.key)
		if (!existing) {
			byKey.set(need.key, need)
			continue
		}
		if (
			need.ownerCredentialForVisitors === true &&
			existing.ownerCredentialForVisitors !== true
		) {
			byKey.set(need.key, {
				...existing,
				ownerCredentialForVisitors: true,
				supplier: 'publisher',
			})
		}
	}
	return [...byKey.values()]
}

type DeclaredCredentialNeed = {
	needKey: string
	description: string
	provider?: string
	/** Kind `secret-provider` only: the provider package name. */
	secretProviderPackage?: string
	/** The dependency that declared an inherited need. */
	from?: string
	/** Why the published slot is invalid, when it failed today's schema. */
	invalid?: string
	via: Array<string>
}

export type DeclaredManifestField = {
	field: SelfPublishCapabilityManifestField
	via: Array<string>
}

/**
 * Declarations for approval review, separate from the fingerprinted entries.
 * Credential needs include bound and unbound needs so review can compare them.
 */
export type PackageCapabilityDeclarations = {
	unboundNeeds: Array<DeclaredCredentialNeed>
	/** Older approval snapshots only contain the unbound display rows. */
	credentialNeeds?: Array<DeclaredCredentialNeed>
	manifestFields: Array<DeclaredManifestField>
}

export type PackageCapabilityComputeResult = {
	capabilitySet: CapabilitySet
	dependencySnapshot: PackageDependencySnapshot
	declarations: PackageCapabilityDeclarations
}

/**
 * Compute the capability set for a package including transitive dependency
 * packages from the resolved published tree, and the lockfile-like dependency
 * snapshot used for internet-visible approval pins.
 *
 * For app packages, dependencies, inherited credential needs, storage use,
 * and app profile grants are computed strictly from the app entry's static
 * import graph (matching the published `app` bundle artifact). Non-app
 * packages keep their whole-package static import graph and credential needs.
 *
 * Each package contributes only what it declares or was granted: credentials
 * that fill its `kody.credentials` needs, its `kody.secretMounts`, its
 * package-scoped credentials, credentials the owner granted it, and package
 * storage when its published source uses it. Implicit user-credential read
 * (self-authored packages) is not a declaration, so it adds nothing here.
 *
 * Callers must only invoke this when a published commit exists. Manifest load
 * failures fail closed (throw) so approval cannot silently omit mounts.
 * Secret values never enter this path: only credential ids, hosts, and names.
 */
export async function computePackageCapabilitySet(input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	packageKodyId: string
	sourceId: string
	requestUrl: string
	publishedCommit: string
	/** The root's credential needs when its stored needs are not this commit's. */
	rootCredentialNeeds?: ReadonlyArray<CredentialNeed>
	/** Published root source files when already loaded (for example during publish). */
	sourceFiles?: Record<string, string>
	/** Parsed root manifest when already loaded (for example during publish). */
	rootManifest?: AuthoredPackageJson
	/** Dependency commits already sealed in a preview bundle. */
	bundledDependencies?: Array<BundleArtifactDependency>
	importNodesCache?: ModuleImportNodesCache
	transferProjection?: {
		loadCredentials: (packageId: string) => Promise<Array<UsableCredential>>
		loadSecrets: (
			input: Parameters<typeof listSecrets>[0],
		) => ReturnType<typeof listSecrets>
		loadMappings: (
			input: Parameters<typeof loadAllCredentialMappingsForPackage>[0],
		) => ReturnType<typeof loadAllCredentialMappingsForPackage>
		profileGrants: Awaited<ReturnType<typeof loadPackageAppProfileGrantNeeds>>
		siteRole: Awaited<ReturnType<typeof loadPackageAppProfileSiteRoleNeed>>
		dependencies?: Array<BundleArtifactDependency>
	}
	/**
	 * When set (for example during publish-time app profile reconciliation),
	 * only include this actor's own personal credentials granted to the org so
	 * another member's personal credentials are not treated as publisher bindings.
	 */
	actorPersonId?: PersonId | null
}): Promise<PackageCapabilityComputeResult> {
	const baseUrl = getAppBaseUrl({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const entries: Array<CapabilitySetEntry> = []
	const declarations = {
		credentialNeeds: [] as Array<DeclaredCredentialNeed>,
		unboundNeeds: [] as Array<DeclaredCredentialNeed>,
		manifestFields: [] as Array<DeclaredManifestField>,
	}
	const viaRoot = [input.packageKodyId]
	const now = new Date()
	let sharedCandidates: Promise<CredentialCandidateIndex> | undefined
	let userSecrets: ReturnType<typeof listSecrets> | undefined
	const loadUserSecrets = () =>
		(userSecrets ??= (input.transferProjection?.loadSecrets ?? listSecrets)({
			env: input.env,
			userId: input.ownerUserId,
			scope: 'user',
		}))
	const loadReachableCredentials = async (packageId: string) => {
		if (input.transferProjection) {
			return [
				indexLiveCredentialCandidates(
					await input.transferProjection.loadCredentials(packageId),
				),
			]
		}
		sharedCandidates ??= listOrgReachableCredentials({
			db: input.env.APP_DB,
			orgId: input.ownerUserId,
			actorPersonId: input.actorPersonId,
			now,
		}).then(indexLiveCredentialCandidates)
		return await Promise.all([
			sharedCandidates,
			listOrgPackageBoundCredentials({
				db: input.env.APP_DB,
				orgId: input.ownerUserId,
				packageId,
				now,
			}).then(indexLiveCredentialCandidates),
		])
	}

	const rootManifest =
		input.rootManifest ??
		(
			await loadPackageManifestBySourceId({
				env: input.env,
				baseUrl,
				userId: input.ownerUserId,
				sourceId: input.sourceId,
				commit: input.publishedCommit,
			})
		).manifest
	const hasApp = Boolean(rootManifest.kody.app?.entry?.trim())
	const importNodesCache =
		input.importNodesCache ?? (hasApp ? new Map() : undefined)
	const rootSourceFiles =
		input.sourceFiles ??
		(await loadRootPublishedSourceFiles({
			env: input.env,
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
		}))
	const appReachable =
		hasApp && rootSourceFiles
			? await collectPackageAppsReachableFiles({
					files: rootSourceFiles,
					manifest: rootManifest,
					importNodesCache,
				})
			: null

	const rootNeeds =
		input.rootCredentialNeeds ??
		(hasApp
			? appReachable
				? (
						await computeAppEntryCredentialNeeds({
							env: input.env,
							userId: input.ownerUserId,
							manifest: rootManifest,
							files: appReachable.reachableFiles,
							importNodesCache,
							visiting: new Set([input.sourceId]),
						})
					).needs
				: ownManifestCredentialNeeds(rootManifest)
			: await loadPublishedCredentialNeeds({
					env: input.env,
					userId: input.ownerUserId,
					sourceId: input.sourceId,
				}))

	const appMappings = new Map<string, Array<UsableCredential>>()
	await appendPackageCapabilityEntries({
		appMappings,
		env: input.env,
		ownerUserId: input.ownerUserId,
		packageId: input.packageId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		baseUrl,
		via: viaRoot,
		entries,
		declarations,
		loadReachableCredentials,
		loadUserSecrets,

		app:
			hasApp && !input.transferProjection
				? { publisher: input.actorPersonId }
				: undefined,
		needs: rootNeeds,
		loadedManifest: rootManifest,
		...(appReachable ? { storageFiles: appReachable.reachableFiles } : {}),
		...(input.transferProjection
			? {
					loadSecrets: input.transferProjection.loadSecrets,
					loadMappings: input.transferProjection.loadMappings,
					...(!appReachable && rootSourceFiles
						? { storageFiles: rootSourceFiles, wholePackageStorage: true }
						: {}),
				}
			: {}),
	})

	await appendAnonymousRealtimeEntry({
		env: input.env,
		ownerUserId: input.ownerUserId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		baseUrl,
		via: viaRoot,
		entries,
		loadedManifest: rootManifest,
	})

	const { dependencySnapshot, dependencyReachableFilesBySourceId } =
		await resolveDependencySnapshot({
			env: input.env,
			ownerUserId: input.ownerUserId,
			packageId: input.packageId,
			packageKodyId: input.packageKodyId,
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
			baseUrl,
			rootManifest,
			rootSourceFiles,
			importNodesCache,
			bundledDependencies: input.bundledDependencies,
			stagedDependencies: input.transferProjection?.dependencies,
		})

	for (const dependency of dependencySnapshot.dependencies) {
		// Only recorded packageId participates in capability union. Legacy
		// artifacts without packageId still appear in the snapshot pin, but
		// runtime grants require bundler provenance packageId.
		// Permanent: stored data or clients from before this change still exist.
		const packageId = dependency.packageId?.trim()
		if (!packageId) continue
		// Artifact dependency lists are flat (no parent chain). Provenance is
		// root -> dependency kodyId.
		const via = [input.packageKodyId, dependency.kodyId]
		await appendPackageCapabilityEntries({
			appMappings,
			env: input.env,
			ownerUserId: input.ownerUserId,
			packageId,
			sourceId: dependency.sourceId,
			publishedCommit: dependency.publishedCommit,
			baseUrl,
			via,
			entries,
			declarations,
			loadReachableCredentials,
			loadUserSecrets,

			...(input.transferProjection
				? {
						loadSecrets: input.transferProjection.loadSecrets,
						loadMappings: input.transferProjection.loadMappings,
					}
				: {}),
			...(hasApp && dependencyReachableFilesBySourceId.has(dependency.sourceId)
				? {
						storageFiles: dependencyReachableFilesBySourceId.get(
							dependency.sourceId,
						),
					}
				: {}),
		})
	}

	const rawProfileGrants = input.transferProjection
		? input.transferProjection.profileGrants
		: await loadPackageAppProfileGrantNeeds({
				db: input.env.APP_DB,
				orgId: input.ownerUserId,
				packageId: input.packageId,
				commit: input.publishedCommit,
			})
	const declaredFolders = declaredAppReadFolders(rootManifest)
	const profileGrants = filterProfileGrantsForAppGraph({
		hasApp,
		grants: rawProfileGrants,
		dependencies: dependencySnapshot.dependencies,
		entries,
		readFolderIds: new Set(declaredFolders.map((folder) => folder.id)),
	})
	const fileGrantIds = new Set(
		profileGrants
			?.filter((grant) => grant.resourceType === 'file')
			.map((grant) => grant.resourceId),
	)
	const readFolders = await loadPackageAppReadFolders(
		input.env,
		input.ownerUserId,
		declaredFolders.filter((folder) => fileGrantIds.has(folder.id)),
	)
	const siteRole = input.transferProjection
		? input.transferProjection.siteRole
		: await loadPackageAppProfileSiteRoleNeed({
				db: input.env.APP_DB,
				orgId: input.ownerUserId,
				packageId: input.packageId,
				commit: input.publishedCommit,
			})
	if (siteRole) {
		entries.push({
			kind: 'profile-grant',
			hosts: [],
			via: viaRoot,
			profileGrant: {
				resourceType: 'site_role',
				resourceId: siteRole,
				permissions: [siteRole],
			},
		})
	}
	for (const grant of profileGrants ?? []) {
		const name =
			grant.resourceType === 'file'
				? readFolders.get(grant.resourceId)?.name
				: undefined
		entries.push({
			kind: 'profile-grant',
			...(name ? { name } : {}),
			hosts: [],
			via: viaRoot,
			profileGrant: {
				resourceType: grant.resourceType,
				resourceId: grant.resourceId,
				permissions: [...grant.permissions],
			},
		})
	}

	const boundNeedKeys = new Set(
		entries.flatMap((entry) => (entry.needKey ? [entry.needKey] : [])),
	)
	const seenNeedKeys = new Set<string>()
	const credentialNeeds = declarations.credentialNeeds.filter((need) => {
		if (seenNeedKeys.has(need.needKey)) return false
		seenNeedKeys.add(need.needKey)
		return true
	})
	seenNeedKeys.clear()
	return {
		capabilitySet: await buildCapabilitySet(entries),
		dependencySnapshot,
		declarations: {
			credentialNeeds,
			// The root closure lists inherited needs first, so its row (with
			// `from`) wins over the dependency's own row for the same key.
			unboundNeeds: declarations.unboundNeeds.filter((need) => {
				if (boundNeedKeys.has(need.needKey)) return false
				if (seenNeedKeys.has(need.needKey)) return false
				seenNeedKeys.add(need.needKey)
				return true
			}),
			manifestFields: declarations.manifestFields,
		},
	}
}

async function loadRootPublishedSourceFiles(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Promise<Record<string, string> | null> {
	const [source, snapshot] = await Promise.all([
		getEntitySourceById(input.env.APP_DB, input.sourceId),
		readPublishedSourceSnapshot({
			env: input.env,
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
		}),
	])
	if (!source || !snapshot) return null
	return packageSourceFiles({ source, files: snapshot.files }).files
}

const packageStoragePermissions = new Set(['package:read', 'package:write'])

/**
 * Filter stored app profile grants against the app entry's computed static
 * import graph so commits published before this fix cannot carry stale
 * `package:execute`, credential, or storage grants from non-app files.
 */
export function filterProfileGrantsForAppGraph(input: {
	hasApp: boolean
	grants: ReadonlyArray<RequestedProfileGrant> | null
	dependencies: ReadonlyArray<BundleArtifactDependency>
	entries: ReadonlyArray<CapabilitySetEntry>
	readFolderIds?: ReadonlySet<string>
}): Array<RequestedProfileGrant> | null {
	if (!input.grants) return null
	if (!input.hasApp)
		return input.grants.filter((grant) => grant.resourceType !== 'file')
	const allowedDependencyPackageIds = new Set(
		input.dependencies.flatMap((dep) =>
			dep.packageId?.trim() ? [dep.packageId.trim()] : [],
		),
	)
	const allowedCredentialIds = new Set(
		input.entries.flatMap((entry) =>
			entry.kind === 'credential' && entry.credentialId
				? [entry.credentialId]
				: [],
		),
	)
	const allowedStorageIds = new Set(
		input.entries.flatMap((entry) =>
			entry.kind === 'storage' && entry.storageId ? [entry.storageId] : [],
		),
	)
	const readOnlyStorageIds = new Set(
		input.entries.flatMap((entry) =>
			entry.kind === 'storage' &&
			entry.storageId &&
			entry.storageAccess === 'read'
				? [entry.storageId]
				: [],
		),
	)
	const filtered: Array<RequestedProfileGrant> = []
	for (const grant of input.grants) {
		if (grant.resourceType === 'file') {
			if (
				input.readFolderIds?.has(grant.resourceId) &&
				grant.permissions.includes('file:read')
			) {
				filtered.push({ ...grant, permissions: ['file:read'] })
			}
			continue
		}
		if (grant.resourceType === 'package') {
			const keptPermissions = grant.permissions.filter((permission) => {
				if (permission === 'package:execute') {
					return allowedDependencyPackageIds.has(grant.resourceId)
				}
				if (packageStoragePermissions.has(permission)) {
					if (
						permission === 'package:write' &&
						readOnlyStorageIds.has(grant.resourceId)
					) {
						return false
					}
					return allowedStorageIds.has(grant.resourceId)
				}
				return true
			})
			if (keptPermissions.length > 0) {
				filtered.push({
					resourceType: grant.resourceType,
					resourceId: grant.resourceId,
					permissions: keptPermissions,
				})
			}
			continue
		}
		if (grant.resourceType === 'credential') {
			if (allowedCredentialIds.has(grant.resourceId)) {
				filtered.push(grant)
			}
			continue
		}
		filtered.push(grant)
	}
	return filtered
}

async function resolveDependencySnapshot(input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	packageKodyId: string
	sourceId: string
	publishedCommit: string
	baseUrl: string
	rootManifest: AuthoredPackageJson
	rootSourceFiles: Record<string, string> | null
	importNodesCache?: ModuleImportNodesCache
	stagedDependencies?: Array<BundleArtifactDependency>
	bundledDependencies?: Array<BundleArtifactDependency>
}): Promise<{
	dependencySnapshot: PackageDependencySnapshot
	dependencyReachableFilesBySourceId: Map<string, Record<string, string>>
}> {
	const root = emptyDependencySnapshot({
		packageId: input.packageId,
		kodyId: input.packageKodyId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	})

	const hasApp = Boolean(input.rootManifest.kody.app?.entry?.trim())
	const appGraphResult =
		hasApp && input.rootSourceFiles && !input.bundledDependencies
			? await resolveAppEntryKodyDependenciesWithFiles({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.ownerUserId,
					rootPackageId: input.packageId,
					manifest: input.rootManifest,
					files: input.rootSourceFiles,
					importNodesCache: input.importNodesCache,
				})
			: null
	const dependencyReachableFilesBySourceId =
		appGraphResult?.reachableFilesBySourceId ?? new Map()
	if (input.stagedDependencies && appGraphResult) {
		const livePins = new Map(
			appGraphResult.dependencies.map((dependency) => [
				dependency.sourceId,
				dependency.publishedCommit,
			]),
		)
		for (const dependency of input.stagedDependencies) {
			const livePin = livePins.get(dependency.sourceId)
			if (livePin && livePin !== dependency.publishedCommit) {
				throw new Error('A staged dependency changed during capability review.')
			}
		}
	}

	const fromArtifact =
		input.bundledDependencies ??
		input.stagedDependencies ??
		(await loadDependenciesFromPublishedArtifact({
			env: input.env,
			ownerUserId: input.ownerUserId,
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
			// Internet-visible is an app-serving flag. Never substitute a module
			// artifact's dependency list for an app package's approval pin.
			preferKind: hasApp ? 'app' : 'module',
		}))
	if (fromArtifact) {
		return {
			dependencySnapshot: canonicalizeDependencySnapshot({
				...root,
				dependencies: fromArtifact,
			}),
			dependencyReachableFilesBySourceId,
		}
	}

	if (hasApp) {
		return {
			dependencySnapshot: canonicalizeDependencySnapshot({
				...root,
				dependencies: appGraphResult?.dependencies ?? [],
			}),
			dependencyReachableFilesBySourceId,
		}
	}

	// Non-app packages (jobs, webhooks, libraries) retain their own declared
	// dependency resolution in addition to static imports when no artifact exists.
	const fromStatic = input.rootSourceFiles
		? await resolveNonAppPackageStaticKodyDependencies({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.ownerUserId,
				rootPackageId: input.packageId,
				manifest: input.rootManifest,
				files: input.rootSourceFiles,
			})
		: []
	const fromDeclared = await walkNonAppDeclaredKodyDependencies({
		env: input.env,
		ownerUserId: input.ownerUserId,
		rootSourceId: input.sourceId,
		rootManifest: input.rootManifest,
		baseUrl: input.baseUrl,
	})
	const mergedBySource = new Map<string, BundleArtifactDependency>()
	for (const dep of [...fromDeclared, ...fromStatic]) {
		mergedBySource.set(dep.sourceId, dep)
	}
	return {
		dependencySnapshot: canonicalizeDependencySnapshot({
			...root,
			dependencies: [...mergedBySource.values()],
		}),
		dependencyReachableFilesBySourceId,
	}
}

async function walkNonAppDeclaredKodyDependencies(input: {
	env: Env
	ownerUserId: OwnerId
	rootSourceId: string
	rootManifest: AuthoredPackageJson
	baseUrl: string
}): Promise<Array<BundleArtifactDependency>> {
	const results: Array<BundleArtifactDependency> = []
	const visitedSourceIds = new Set<string>([input.rootSourceId])
	const queue: Array<{ manifest: AuthoredPackageJson; depth: number }> = [
		{ manifest: input.rootManifest, depth: 0 },
	]
	while (queue.length > 0) {
		const next = queue.shift()
		if (!next) continue
		for (const depName of listKodyPackageDependencyNames(
			next.manifest.kody.dependencies,
		)) {
			const row = await getSavedPackageByName(input.env.APP_DB, {
				userId: input.ownerUserId,
				name: depName,
			})
			if (!row || visitedSourceIds.has(row.sourceId)) continue
			const source = await getEntitySourceById(input.env.APP_DB, row.sourceId)
			const publishedCommit = source
				? (servingArtifactCommitForSource(source) ?? source.published_commit)
				: null
			if (!publishedCommit) continue
			visitedSourceIds.add(row.sourceId)
			results.push({
				sourceId: row.sourceId,
				publishedCommit,
				kodyId: row.kodyId,
				packageName: row.name,
				packageId: row.id,
				...(next.depth > 0 ? { transitive: true } : {}),
			})
			try {
				const loaded = await loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.ownerUserId,
					sourceId: row.sourceId,
					commit: publishedCommit,
				})
				queue.push({ manifest: loaded.manifest, depth: next.depth + 1 })
			} catch (error) {
				reportHandledError('non-app-declared-dependency-manifest-load', error)
			}
		}
	}
	return results
}

async function loadDependenciesFromPublishedArtifact(input: {
	env: Env
	ownerUserId: OwnerId
	sourceId: string
	publishedCommit: string
	preferKind: 'app' | 'module'
}): Promise<Array<BundleArtifactDependency> | null> {
	const rows = (
		await listPublishedBundleArtifactsBySourceId(
			input.env.APP_DB,
			input.ownerUserId,
			input.sourceId,
		)
	).filter((row) => row.publishedCommit === input.publishedCommit)
	const preferred = rows.find((row) => row.artifactKind === input.preferKind)
	if (!preferred) return null
	try {
		const parsed = JSON.parse(preferred.dependenciesJson) as unknown
		// Wrong-shaped dependenciesJson is treated like malformed JSON so
		// resolveDependencySnapshot falls back to walking the import graph.
		if (!Array.isArray(parsed)) return null
		const dependencies: Array<BundleArtifactDependency> = []
		for (const entry of parsed) {
			if (!entry || typeof entry !== 'object') continue
			const dep = entry as Record<string, unknown>
			const sourceId = String(dep.sourceId ?? '')
			const publishedCommit = String(dep.publishedCommit ?? '')
			const kodyId = String(dep.kodyId ?? '')
			if (!sourceId || !publishedCommit || !kodyId) continue
			const dependency: BundleArtifactDependency = {
				sourceId,
				publishedCommit,
				kodyId,
			}
			if (typeof dep.packageName === 'string' && dep.packageName.trim()) {
				dependency.packageName = dep.packageName
			}
			if (typeof dep.packageId === 'string' && dep.packageId.trim()) {
				dependency.packageId = dep.packageId
			}
			if (dep.transitive === true) {
				dependency.transitive = true
			}
			dependencies.push(dependency)
		}
		return dependencies
	} catch {
		// Malformed dependenciesJson: fall through to walking the import graph.
		return null
	}
}

/**
 * The root app's `kody.app.realtime.anonymous` opt-in. Only the root serves
 * sockets, so dependencies never add one. Apps without the opt-in add no
 * entry, so their fingerprints stay what they were.
 */
async function appendAnonymousRealtimeEntry(input: {
	env: Env
	ownerUserId: OwnerId
	sourceId: string
	publishedCommit: string
	baseUrl: string
	via: Array<string>
	entries: Array<CapabilitySetEntry>
	loadedManifest?: AuthoredPackageJson
}) {
	const manifest =
		input.loadedManifest ??
		(
			await loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.ownerUserId,
				sourceId: input.sourceId,
				commit: input.publishedCommit,
			})
		).manifest
	if (!manifest.kody.app?.entry?.trim()) return
	const mode = getPackageAppAnonymousRealtimeMode(manifest)
	if (!mode) return
	input.entries.push({
		kind: 'realtime',
		anonymousRealtime: mode,
		hosts: [],
		via: input.via,
	})
}

type CredentialCandidateIndex = ReturnType<typeof indexLiveCredentialCandidates>

function indexLiveCredentialCandidates(credentials: Array<UsableCredential>) {
	const byId = new Map<string, UsableCredential>()
	const byProvider = new Map<string, Array<UsableCredential>>()
	const providerlessPackageKeys = new Map<string, Array<UsableCredential>>()
	for (const credential of liveUsableCredentials(credentials)) {
		byId.set(credential.id, credential)
		const index =
			credential.provider === null ? providerlessPackageKeys : byProvider
		const key =
			credential.provider ?? (credential.packageId ? credential.name : null)
		if (key === null) continue
		let matches = index.get(key)
		if (!matches) index.set(key, (matches = []))
		matches.push(credential)
	}
	return { byId, byProvider, providerlessPackageKeys }
}

async function appendPackageCapabilityEntries(input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	sourceId: string
	publishedCommit: string
	baseUrl: string
	via: Array<string>
	entries: Array<CapabilitySetEntry>
	declarations: PackageCapabilityDeclarations & {
		credentialNeeds: Array<DeclaredCredentialNeed>
	}
	loadReachableCredentials: (
		packageId: string,
	) => Promise<Array<CredentialCandidateIndex>>
	loadUserSecrets: () => ReturnType<typeof listSecrets>

	/** Needs beyond the package's own manifest (the root's published closure). */
	needs?: ReadonlyArray<CredentialNeed>
	/** Pre-loaded manifest to avoid redundant loads for the root package. */
	loadedManifest?: AuthoredPackageJson
	/** Scoped source files for storage detection (for example app-entry reachable files). */
	storageFiles?: Record<string, string>
	wholePackageStorage?: boolean
	loadSecrets?: typeof listSecrets
	app?: { publisher?: PersonId | null }
	appMappings: Map<string, Array<UsableCredential>>
	loadMappings?: typeof loadAllCredentialMappingsForPackage
}): Promise<void> {
	const [loaded, storageAccess] = await Promise.all([
		input.loadedManifest
			? Promise.resolve({ manifest: input.loadedManifest })
			: loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.ownerUserId,
					sourceId: input.sourceId,
					commit: input.publishedCommit,
				}),
		// Only the app entry graph can prove read-only storage. Whole-package
		// scans (jobs, webhooks, exports) always keep read and write.
		input.storageFiles
			? sourceFilesPackageStorageAccess(input.storageFiles).then((access) =>
					access && input.wholePackageStorage ? ('write' as const) : access,
				)
			: publishedPackageUsesStorage({
					env: input.env,
					sourceId: input.sourceId,
					publishedCommit: input.publishedCommit,
				}).then((uses): PackageStorageAccess | null => (uses ? 'write' : null)),
	])
	for (const field of selfPublishCapabilityManifestFields) {
		if (declaresAny(loaded.manifest.kody[field])) {
			input.declarations.manifestFields.push({ field, via: input.via })
		}
	}
	for (const [needKey, invalid] of Object.entries(
		loaded.manifest.kody.invalidCredentialSlots ?? {},
	)) {
		const need = {
			needKey,
			description: '',
			invalid,
			via: input.via,
		}
		input.declarations.credentialNeeds.push(need)
		input.declarations.unboundNeeds.push(need)
	}
	if (storageAccess) {
		input.entries.push({
			kind: 'storage',
			storageId: input.packageId,
			...(storageAccess === 'read' ? { storageAccess: 'read' as const } : {}),
			hosts: [],
			via: input.via,
		})
	}
	const userMountNames = new Set<string>()
	for (const mount of Object.values(loaded.manifest.kody.secretMounts ?? {})) {
		const name = mount.name.trim()
		if (!name) continue
		const scope = mount.scope ?? 'user'
		if (scope === 'user') userMountNames.add(name)
	}

	const packageStorageContext = {
		sessionId: null,
		appId: input.packageId,
		packageId: input.packageId,
		storageId: input.packageId,
	}

	const [userSecrets, packageSecrets] = await Promise.all([
		input.loadUserSecrets(),
		(input.loadSecrets ?? listSecrets)({
			env: input.env,
			userId: input.ownerUserId,
			scope: 'package',
			storageContext: packageStorageContext,
		}),
	])

	const seenCredentialIds = new Set<string>()
	for (const secret of packageSecrets) {
		if (seenCredentialIds.has(secret.credentialId)) continue
		seenCredentialIds.add(secret.credentialId)
		input.entries.push({
			kind: 'credential',
			credentialId: secret.credentialId,
			name: secret.name,
			source: 'package',
			credentialKind: 'secret',
			hosts: secret.allowedHosts,
			placement: null,
			via: input.via,
		})
	}
	for (const secret of userSecrets) {
		if (seenCredentialIds.has(secret.credentialId)) continue
		const mounted = userMountNames.has(secret.name)
		const granted = secret.allowedPackages.includes(input.packageId)
		if (!granted && !mounted) continue
		seenCredentialIds.add(secret.credentialId)
		input.entries.push({
			kind: 'credential',
			credentialId: secret.credentialId,
			name: secret.name,
			source: mounted ? 'mount' : 'grant',
			credentialKind: 'secret',
			hosts: secret.allowedHosts,
			placement: null,
			via: input.via,
		})
	}

	const needs = mergeOwnNeedsOntoClosure({
		closure: input.needs,
		own: ownManifestCredentialNeeds(loaded.manifest),
	})
	if (needs.length === 0) return
	const [reachableCredentials, mappings] = await Promise.all([
		input.loadReachableCredentials(input.packageId),
		(input.loadMappings ?? loadAllCredentialMappingsForPackage)({
			db: input.env.APP_DB,
			orgId: input.ownerUserId,
			packageId: input.packageId,
		}),
	])
	const publisher =
		input.app && mappings.length
			? (input.app.publisher ??
				(await input.env.APP_DB.prepare(
					'SELECT published_by_person_id FROM package_app_authority WHERE owner_id=? AND package_id=? AND publisher_unknown=0',
				)
					.bind(input.ownerUserId, input.packageId)
					.first<PersonId>('published_by_person_id')))
			: null
	const binding = publisher
		? await loadOrgBindingForOrg(input.env.APP_DB, publisher, input.ownerUserId)
		: null
	// A mapping the publisher cannot use can fall through to automatic selection.
	const publisherCredentials =
		publisher && binding
			? liveUsableCredentials(
					await listUsableCredentials({
						env: input.env,
						request: deriveRequestContext({
							user: { userId: publisher },
							orgBinding: binding,
							source: { kind: 'package-app' },
						}),
						packageId: input.packageId,
					}),
				)
			: null
	const mappedIdsByNeed = new Map<string, Array<string>>()
	for (const row of mappings) {
		let ids = mappedIdsByNeed.get(row.needKey)
		if (!ids) mappedIdsByNeed.set(row.needKey, (ids = []))
		for (const id of row.credentialIds) ids.push(id)
	}
	// A credential visitors may use through a need is its own entry even when
	// the package also reaches it another way, so the flag always reaches the
	// fingerprint and the approval page.
	const seenVisitorEntries = new Set<string>()
	for (const need of needs) {
		const declaration = {
			needKey: need.key,
			description: need.description,
			provider: need.provider,
			...(need.package ? { secretProviderPackage: need.package } : {}),
			...(need.from ? { from: need.from } : {}),
			via: input.via,
		}
		input.declarations.credentialNeeds.push(declaration)
		// Visitors select their own credentials at consent. These needs bind
		// nothing for the publisher's app profile.
		if (need.supplier === 'executor') continue
		const forVisitors = need.ownerCredentialForVisitors === true
		// A stored mapping (any layer) can point the need at a credential the
		// provider match would not pick, so list those too.
		const mapped = (mappedIdsByNeed.get(need.key) ?? []).flatMap((id) => {
			const credential = reachableCredentials
				.findLast((index) => index.byId.has(id))
				?.byId.get(id)
			return credential ? [credential] : []
		})
		const resolution = resolveNeedCandidates(
			need,
			reachableCredentials.flatMap((index) => [
				...(index.byProvider.get(need.provider) ?? []),
				...(index.providerlessPackageKeys.get(need.key) ?? []),
			]),
		)
		// Only the app's applicable explicit mapping can replace automatic reach.
		// Keep the full candidate set when a mapping is stale or cannot be verified.
		const [savedNeed] = savedCredentialNeeds([need])
		let reach = [
			...mapped,
			...(resolution.autoPick ? [resolution.autoPick] : resolution.candidates),
		]
		// Dependencies read the app entry's mappings. Reuse only an explicit
		// decision for the same declared need, leaving unrelated access intact.
		const mappingKey = JSON.stringify([
			need.key,
			need.provider,
			need.kind,
			need.supplier,
			forVisitors,
		])
		if (!input.app && savedNeed) {
			reach = input.appMappings.get(mappingKey) ?? reach
		}
		if (publisherCredentials && savedNeed) {
			const mine = mappings.find(
				(row) =>
					row.needKey === need.key &&
					row.target.target === 'mine' &&
					row.target.personId === publisher,
			)
			const org = mappings.find(
				(row) => row.needKey === need.key && row.target.target === 'org',
			)
			const stored = resolveDeclaredCredentialNeed(
				savedNeed,
				publisherCredentials,
				{
					mine: mine?.credentialIds,
					org: org?.credentialIds,
					grandfatheredJson: org?.grandfatheredJson,
				},
				true,
			).mapping
			if (stored && stored.status !== 'unusable') {
				reach = stored.status === 'ready' ? stored.credentials : []
				input.appMappings.set(mappingKey, reach)
			}
		}
		if (reach.length === 0) {
			input.declarations.unboundNeeds.push(declaration)
			continue
		}
		for (const candidate of reach) {
			if (forVisitors) {
				const visitorKey = `${need.key}\0${candidate.id}`
				if (seenVisitorEntries.has(visitorKey)) continue
				seenVisitorEntries.add(visitorKey)
			} else if (seenCredentialIds.has(candidate.id)) {
				continue
			}
			seenCredentialIds.add(candidate.id)
			input.entries.push({
				kind: 'credential',
				credentialId: candidate.id,
				name: candidate.name,
				source: 'need',
				needKey: need.key,
				...(forVisitors ? { ownerCredentialForVisitors: true as const } : {}),
				credentialKind: candidate.kind,
				hosts: candidate.hosts,
				placement: null,
				via: input.via,
			})
		}
	}
}
