import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import {
	loadPackageAppProfileGrantNeeds,
	loadPackageAppProfileSiteRoleNeed,
} from '#worker/package-runtime/package-app-profile.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { listSecrets } from '#mcp/secrets/service.ts'
import {
	listOrgReachableCredentials,
	liveUsableCredentials,
	resolveNeedCandidates,
	type UsableCredential,
} from '#worker/credentials/credential-candidates.ts'
import { loadAllCredentialMappingsForPackage } from '#worker/credentials/credential-mappings.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import {
	ownCredentialNeeds,
	type CredentialNeed,
} from '#worker/credentials/credential-needs.ts'
import { getPackageAppAnonymousRealtimeMode } from '#worker/package-registry/manifest.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { listKodyPackageDependencyNames } from '#worker/package-registry/types.ts'
import { resolveSavedPackageImport } from '#worker/package-runtime/package-import-resolution.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { listPublishedBundleArtifactsBySourceId } from '#worker/repo/published-bundle-artifacts-repo.ts'
import type { BundleArtifactDependency } from '#worker/package-runtime/published-runtime-artifacts.ts'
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
import { publishedPackageUsesStorage } from './package-storage-use.ts'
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
			})
		}
	}
	return [...byKey.values()]
}

/** A declared `kody.credentials` need no reachable credential fills yet. */
export type UnboundCredentialNeed = {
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
 * What the published tree declares beyond its reachable entries. Display only:
 * never part of the fingerprint, so approvals stay stable, but the approval
 * page lists them because declaring them still needs the owner's approval.
 */
export type PackageCapabilityDeclarations = {
	unboundNeeds: Array<UnboundCredentialNeed>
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
 * Prefer dependencies recorded on the published `app` (or `module`) bundle
 * artifact for the root published commit. Fall back to walking declared
 * `kody.dependencies` when no artifact deps exist yet.
 *
 * Each package contributes only what it declares or was granted: credentials
 * that fill its `kody.credentials` needs, its `kody.secretMounts`, its
 * package-scoped credentials, credentials the owner granted it, and package
 * storage when its published source uses it. Implicit user-credential read
 * (self-authored packages) is not a declaration, so it adds nothing here.
 *
 * Callers must only invoke this when a published commit exists. Manifest load
 * failures fail closed (throw) so approval cannot silently omit mounts.
 * Secret values never enter this path — only credential ids, hosts, and names.
 */
const decodeJsonUnknown = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Unknown),
)

export const computePackageCapabilitySet = Effect.fn(
	'package-capabilities.compute-package-capability-set.computePackageCapabilitySet',
)(function* (input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	packageKodyId: string
	sourceId: string
	requestUrl: string
	publishedCommit: string
	/** The root's credential needs when its stored needs are not this commit's. */
	rootCredentialNeeds?: ReadonlyArray<CredentialNeed>
}) {
	const baseUrl = getAppBaseUrl({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const entries: Array<CapabilitySetEntry> = []
	const declarations: PackageCapabilityDeclarations = {
		unboundNeeds: [],
		manifestFields: [],
	}
	const viaRoot = [input.packageKodyId]
	const reachableByPackage = new Map<string, Array<UsableCredential>>()
	const loadReachableCredentials = (packageId: string) =>
		Effect.gen(function* () {
			const existing = reachableByPackage.get(packageId)
			if (existing) return existing
			const raw = yield* legacy('credentials.listOrgReachableCredentials', () =>
				listOrgReachableCredentials({
					db: input.env.APP_DB,
					orgId: input.ownerUserId,
					packageId,
				}),
			)
			const next = liveUsableCredentials(raw)
			reachableByPackage.set(packageId, next)
			return next
		})

	yield* appendPackageCapabilityEntries({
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
		// The root runs its whole published closure, inherited needs included,
		// and its mappings are stored against those keys on the root package.
		needs:
			input.rootCredentialNeeds ??
			(yield* legacy('credentials.loadPublishedCredentialNeeds', () =>
				loadPublishedCredentialNeeds({
					env: input.env,
					userId: input.ownerUserId,
					sourceId: input.sourceId,
				}),
			)),
	})

	yield* appendAnonymousRealtimeEntry({
		env: input.env,
		ownerUserId: input.ownerUserId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		baseUrl,
		via: viaRoot,
		entries,
	})

	const dependencySnapshot = yield* resolveDependencySnapshot({
		env: input.env,
		ownerUserId: input.ownerUserId,
		packageId: input.packageId,
		packageKodyId: input.packageKodyId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		baseUrl,
		requestUrl: input.requestUrl,
	})

	for (const dependency of dependencySnapshot.dependencies) {
		// Only recorded packageId participates in capability union. Legacy
		// artifacts without packageId still appear in the snapshot pin, but
		// runtime grants require bundler provenance packageId.
		// Permanent: stored data or clients from before this change still exist.
		const packageId = dependency.packageId?.trim()
		if (!packageId) continue
		// Artifact dependency lists are flat (no parent chain). Provenance is
		// root → dependency kodyId; full intermediate paths need the graph walk
		// (manifest fallback tracks depth only as transitive today).
		const via = [input.packageKodyId, dependency.kodyId]
		yield* appendPackageCapabilityEntries({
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
		})
	}

	const profileGrants = yield* legacy(
		'package-app-profile.loadPackageAppProfileGrantNeeds',
		() =>
			loadPackageAppProfileGrantNeeds({
				db: input.env.APP_DB,
				orgId: input.ownerUserId,
				packageId: input.packageId,
				commit: input.publishedCommit,
			}),
	)
	const siteRole = yield* legacy(
		'package-app-profile.loadPackageAppProfileSiteRoleNeed',
		() =>
			loadPackageAppProfileSiteRoleNeed({
				db: input.env.APP_DB,
				orgId: input.ownerUserId,
				packageId: input.packageId,
				commit: input.publishedCommit,
			}),
	)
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
		entries.push({
			kind: 'profile-grant',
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
	return {
		capabilitySet: yield* buildCapabilitySet(entries),
		dependencySnapshot,
		declarations: {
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
	} satisfies PackageCapabilityComputeResult
})

const resolveDependencySnapshot = Effect.fn(
	'package-capabilities.compute-package-capability-set.resolveDependencySnapshot',
)(function* (input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	packageKodyId: string
	sourceId: string
	publishedCommit: string
	baseUrl: string
	requestUrl: string
}) {
	const root = emptyDependencySnapshot({
		packageId: input.packageId,
		kodyId: input.packageKodyId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	})

	const rootManifest = yield* legacy(
		'package-registry.loadPackageManifestBySourceId',
		() =>
			loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.ownerUserId,
				sourceId: input.sourceId,
				commit: input.publishedCommit,
			}),
	)
	const hasApp = Boolean(rootManifest.manifest.kody.app?.entry?.trim())
	const fromArtifact = yield* loadDependenciesFromPublishedArtifact({
		env: input.env,
		ownerUserId: input.ownerUserId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		// Internet-visible is an app-serving flag. Never substitute a module
		// artifact's dependency list for an app package's approval pin.
		preferKind: hasApp ? 'app' : 'module',
	})
	if (fromArtifact) {
		return canonicalizeDependencySnapshot({
			...root,
			dependencies: fromArtifact,
		})
	}

	const fromManifest = yield* walkDeclaredKodyDependencies({
		env: input.env,
		ownerUserId: input.ownerUserId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		baseUrl: input.baseUrl,
		rootPackageName: rootManifest.manifest.name,
	})
	return canonicalizeDependencySnapshot({
		...root,
		dependencies: fromManifest,
	})
})

const loadDependenciesFromPublishedArtifact = Effect.fn(
	'package-capabilities.compute-package-capability-set.loadDependenciesFromPublishedArtifact',
)(function* (input: {
	env: Env
	ownerUserId: OwnerId
	sourceId: string
	publishedCommit: string
	preferKind: 'app' | 'module'
}) {
	const rows = (yield* legacy(
		'published-bundle-artifacts.listPublishedBundleArtifactsBySourceId',
		() =>
			listPublishedBundleArtifactsBySourceId(
				input.env.APP_DB,
				input.ownerUserId,
				input.sourceId,
			),
	)).filter((row) => row.publishedCommit === input.publishedCommit)
	const preferred = rows.find((row) => row.artifactKind === input.preferKind)
	if (!preferred) return null
	const decoded = decodeJsonUnknown(preferred.dependenciesJson)
	if (Option.isNone(decoded)) {
		// Malformed dependenciesJson: fall through to declared-deps walk.
		return null
	}
	const parsed = decoded.value
	// Wrong-shaped dependenciesJson is treated like malformed JSON so
	// resolveDependencySnapshot falls back to the declared-deps walk.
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
})

const walkDeclaredKodyDependencies = Effect.fn(
	'package-capabilities.compute-package-capability-set.walkDeclaredKodyDependencies',
)(function* (input: {
	env: Env
	ownerUserId: OwnerId
	sourceId: string
	publishedCommit: string
	baseUrl: string
	rootPackageName: string
}) {
	const dependencies = new Map<string, BundleArtifactDependency>()
	const visitedSourceIds = new Set<string>([input.sourceId])
	const queue: Array<{ sourceId: string; depth: number }> = [
		{ sourceId: input.sourceId, depth: 0 },
	]

	while (queue.length > 0) {
		const next = queue.shift()
		if (!next) continue
		const loaded = yield* legacy(
			'package-registry.loadPackageManifestBySourceId',
			() =>
				loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.ownerUserId,
					sourceId: next.sourceId,
					...(next.sourceId === input.sourceId
						? { commit: input.publishedCommit }
						: {}),
				}),
		)
		const names = listKodyPackageDependencyNames(
			loaded.manifest.kody.dependencies,
		)
		for (const packageName of names) {
			if (input.rootPackageName && packageName === input.rootPackageName) {
				continue
			}
			const resolution = yield* legacy(
				'package-runtime.resolveSavedPackageImport',
				() =>
					resolveSavedPackageImport({
						db: input.env.APP_DB,
						userId: input.ownerUserId,
						specifier: { packageName, exportName: '.' },
					}),
			)
			if (!resolution) continue
			const source = yield* legacy('entity-sources.getEntitySourceById', () =>
				getEntitySourceById(input.env.APP_DB, resolution.row.sourceId),
			)
			const publishedCommit = source?.published_commit ?? null
			if (!publishedCommit) continue
			if (!dependencies.has(resolution.row.id)) {
				const dependency: BundleArtifactDependency = {
					sourceId: resolution.row.sourceId,
					publishedCommit,
					kodyId: resolution.row.kodyId,
					packageName: resolution.row.name,
					packageId: resolution.row.id,
				}
				if (next.depth > 0) {
					dependency.transitive = true
				}
				dependencies.set(resolution.row.id, dependency)
			}
			if (!visitedSourceIds.has(resolution.row.sourceId)) {
				visitedSourceIds.add(resolution.row.sourceId)
				queue.push({
					sourceId: resolution.row.sourceId,
					depth: next.depth + 1,
				})
			}
		}
	}

	return [...dependencies.values()]
})

/**
 * The root app's `kody.app.realtime.anonymous` opt-in. Only the root serves
 * sockets, so dependencies never add one. Apps without the opt-in add no
 * entry, so their fingerprints stay what they were.
 */
const appendAnonymousRealtimeEntry = Effect.fn(
	'package-capabilities.compute-package-capability-set.appendAnonymousRealtimeEntry',
)(function* (input: {
	env: Env
	ownerUserId: OwnerId
	sourceId: string
	publishedCommit: string
	baseUrl: string
	via: Array<string>
	entries: Array<CapabilitySetEntry>
}) {
	const loaded = yield* legacy(
		'package-registry.loadPackageManifestBySourceId',
		() =>
			loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.ownerUserId,
				sourceId: input.sourceId,
				commit: input.publishedCommit,
			}),
	)
	if (!loaded.manifest.kody.app?.entry?.trim()) return
	const mode = getPackageAppAnonymousRealtimeMode(loaded.manifest)
	if (!mode) return
	input.entries.push({
		kind: 'realtime',
		anonymousRealtime: mode,
		hosts: [],
		via: input.via,
	})
})

const appendPackageCapabilityEntries = Effect.fn(
	'package-capabilities.compute-package-capability-set.appendPackageCapabilityEntries',
)(function* (input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	sourceId: string
	publishedCommit: string
	baseUrl: string
	via: Array<string>
	entries: Array<CapabilitySetEntry>
	declarations: PackageCapabilityDeclarations
	loadReachableCredentials: (
		packageId: string,
	) => Effect.Effect<Array<UsableCredential>, unknown>
	/** Needs beyond the package's own manifest (the root's published closure). */
	needs?: ReadonlyArray<CredentialNeed>
}) {
	const [loaded, usesStorage] = yield* Effect.all(
		[
			legacy('package-registry.loadPackageManifestBySourceId', () =>
				loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.ownerUserId,
					sourceId: input.sourceId,
					commit: input.publishedCommit,
				}),
			),
			publishedPackageUsesStorage({
				env: input.env,
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
			}),
		],
		{ concurrency: 'unbounded' },
	)
	for (const field of selfPublishCapabilityManifestFields) {
		if (declaresAny(loaded.manifest.kody[field])) {
			input.declarations.manifestFields.push({ field, via: input.via })
		}
	}
	for (const [needKey, invalid] of Object.entries(
		loaded.manifest.kody.invalidCredentialSlots ?? {},
	)) {
		input.declarations.unboundNeeds.push({
			needKey,
			description: '',
			invalid,
			via: input.via,
		})
	}
	if (usesStorage) {
		input.entries.push({
			kind: 'storage',
			storageId: input.packageId,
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

	const [userSecrets, packageSecrets] = yield* Effect.all(
		[
			legacy('secrets.listSecrets', () =>
				listSecrets({
					env: input.env,
					userId: input.ownerUserId,
					scope: 'user',
				}),
			),
			legacy('secrets.listSecrets', () =>
				listSecrets({
					env: input.env,
					userId: input.ownerUserId,
					scope: 'package',
					storageContext: packageStorageContext,
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)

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
		own: ownCredentialNeeds(loaded.manifest.kody.credentials),
	})
	if (needs.length === 0) return
	const [reachableCredentials, mappings] = yield* Effect.all(
		[
			input.loadReachableCredentials(input.packageId),
			legacy('credentials.loadAllCredentialMappingsForPackage', () =>
				loadAllCredentialMappingsForPackage({
					db: input.env.APP_DB,
					orgId: input.ownerUserId,
					packageId: input.packageId,
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const reachableById = new Map(
		reachableCredentials.map((credential) => [credential.id, credential]),
	)
	// A credential visitors may use through a need is its own entry even when
	// the package also reaches it another way, so the flag always reaches the
	// fingerprint and the approval page.
	const seenVisitorEntries = new Set<string>()
	for (const need of needs) {
		const forVisitors = need.ownerCredentialForVisitors === true
		// A stored mapping (any layer) can point the need at a credential the
		// provider match would not pick, so list those too.
		const mapped = mappings
			.filter((row) => row.needKey === need.key)
			.flatMap((row) => row.credentialIds)
			.flatMap((id) => {
				const credential = reachableById.get(id)
				return credential ? [credential] : []
			})
		const resolution = resolveNeedCandidates(need, reachableCredentials)
		const fromResolution = resolution.autoPick
			? [resolution.autoPick]
			: resolution.candidates
		if (mapped.length === 0 && fromResolution.length === 0) {
			input.declarations.unboundNeeds.push({
				needKey: need.key,
				description: need.description,
				provider: need.provider,
				...(need.package ? { secretProviderPackage: need.package } : {}),
				...(need.from ? { from: need.from } : {}),
				via: input.via,
			})
			continue
		}
		for (const candidate of [...mapped, ...fromResolution]) {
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
})
