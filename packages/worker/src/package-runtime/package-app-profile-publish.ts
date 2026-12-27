/**
 * Publish-time half of the package app profile (ADR 0104): the static scan
 * that may grant access, and the reconcile finalize runs before a version
 * serves. Kept apart from the runtime half so the app runtime does not load
 * the scanner and the capability-set builder.
 */
import {
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	packageAppFolderApprovalReason,
	packageAppFolderLabel,
} from '#universal/capability-review-app-access.ts'
import {
	computeCredentialNeedsForPublishOrBackfill,
	packageSourceFiles,
} from '#worker/credentials/credential-needs-closure.ts'
import {
	listScannableModulePaths,
	parseModule,
} from '#worker/credentials/module-placeholder-scan.ts'
import { getStaticCapabilityIndexRegistry } from '#worker/mcp/capabilities/registry.ts'
import { logOrgAuditEvent } from '#worker/orgs/org-audit.ts'
import {
	collectModuleKodyCalls,
	needsCapabilityDeclaration,
} from '#worker/package-codemods/codemods/0017-detect-package-app-visitor-authority.ts'
import {
	type ClosurePackageLoader,
	createSavedPackageClosureLoader,
	scanPackageAppImportClosure,
} from '#worker/package-codemods/package-app-capability-closure.ts'
import { getLatestPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import type { CapabilitySetEntry } from '#worker/package-capabilities/capability-set.ts'
import { computePackageCapabilitySet } from '#worker/package-capabilities/compute-package-capability-set.ts'
import {
	listAuthoredPackageAppViews,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	declaredAppReadFolders,
	type AuthoredPackageJson,
} from '#worker/package-registry/types.ts'
import { declaredCapabilitiesOf } from './package-app-effective-capabilities.ts'
import { collectAppEntryReachableFiles } from './app-entry-import-graph.ts'
import type { ModuleImportNodesCache } from './import-specifiers.ts'
import type { RequestedProfileGrant } from '#worker/profiles/rules.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	packageAppProfileIsCurrent,
	resolvePackageAppPublishingPerson,
} from './package-app-authority.ts'
import {
	ensurePackageAppProfile,
	loadPackageAppProfile,
	holdsSiteRoleLive,
	loadPackageAppProfileGrantNeedsRecord,
	loadPackageAppProfileSiteRoleNeed,
	setPackageAppProfileSiteRole,
	markPackageAppProfileGrantsApplied,
	packageAppProfileGrantsMissing,
	loadPublisherAccess,
	loadPackageAppProfileSiteRole,
	packageAppProfileGrantsNotHeld,
	PackageAppProfileGrantsMissingError,
	requestPackageAppProfileReview,
	recordPackageAppProfileGrantNeeds,
	removeUndeclaredPackageAppFolderGrants,
	packageAppProfileNeeds,
	type PackageAppProfileMissing,
	replacePackageAppProfileGrants,
	resolvePackageAppProfileNeeds,
} from './package-app-profile.ts'
import { loadPackageAppReadFolders } from './package-app-folders.ts'

export type PackageAppProfileScan =
	| {
			status: 'clean'
			/** Declared capabilities the app and its imports call, by name. */
			capabilities: Array<string>
	  }
	| { status: 'uncertain'; reasons: Array<string> }

/**
 * The static scan that may grant access: every Kody call in the app and its
 * static import closure has a literal name the app declares. Anything picked
 * at run time, an import that does not resolve, or a walk that runs out of
 * time makes it uncertain.
 */
export async function scanPackageAppForProfile(input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	appPackageId: string
	loadPackage: ClosurePackageLoader
	budgetMs?: number
	importNodesCache?: ModuleImportNodesCache
}): Promise<PackageAppProfileScan> {
	const importNodesCache = input.importNodesCache ?? new Map()
	// Each app is scanned against its own entry and its own declarations, so
	// one app's declaration never covers a call another app makes.
	const views = listAuthoredPackageAppViews(input.manifest)
	if (views.length > 1) {
		const scans = await Promise.all(
			views.map(async (view) => ({
				appId: view.appId,
				scan: await scanOnePackageAppForProfile({
					...input,
					manifest: view.manifest,
					importNodesCache,
				}),
			})),
		)
		const appReasons = scans.flatMap(({ appId, scan }) =>
			scan.status === 'uncertain'
				? scan.reasons.map((reason) => `App "${appId}": ${reason}`)
				: [],
		)
		if (appReasons.length > 0) {
			return { status: 'uncertain', reasons: appReasons }
		}
		return {
			status: 'clean',
			capabilities: [
				...new Set(
					scans.flatMap(({ scan }) =>
						scan.status === 'clean' ? scan.capabilities : [],
					),
				),
			].sort(),
		}
	}
	return await scanOnePackageAppForProfile({
		...input,
		manifest: views[0]?.manifest ?? input.manifest,
		importNodesCache,
	})
}

async function scanOnePackageAppForProfile(input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	appPackageId: string
	loadPackage: ClosurePackageLoader
	budgetMs?: number
	importNodesCache: ModuleImportNodesCache
}): Promise<PackageAppProfileScan> {
	const { importNodesCache, manifest } = input
	const declared = new Set(declaredCapabilitiesOf(manifest))
	const reasons: Array<string> = []
	const called = new Set<string>()
	const appReachable = await collectAppEntryReachableFiles({
		files: input.sourceFiles,
		manifest,
		importNodesCache,
	})
	const rootFiles = appReachable
		? appReachable.reachableFiles
		: input.sourceFiles
	const rootPaths = appReachable
		? Object.keys(appReachable.reachableFiles)
				.filter((path) => /\.(?:[cm]?[jt]sx?)$/i.test(path))
				.sort()
		: (await listScannableModulePaths(rootFiles)).sort()
	for (const path of rootPaths) {
		const source = rootFiles[path]
		if (typeof source !== 'string') continue
		const parsed = await parseModule(source, path)
		if (!parsed) {
			reasons.push(`\`${path}\` could not be parsed.`)
			continue
		}
		const calls = collectModuleKodyCalls(parsed)
		for (const name of calls.names) called.add(name)
		if (calls.computedCalls + calls.mcpCalls > 0) {
			reasons.push(
				`\`${path}\` picks capability names at run time or uses unsupported MCP call syntax.`,
			)
		}
	}
	let timer: ReturnType<typeof setTimeout> | undefined
	const timedOut = new Promise<'timeout'>((resolve) => {
		timer = setTimeout(() => resolve('timeout'), input.budgetMs ?? 5_000)
	})
	try {
		const closure = await Promise.race([
			scanPackageAppImportClosure({
				appPackageId: input.appPackageId,
				appFiles: input.sourceFiles,
				manifest,
				loadPackage: input.loadPackage,
				importNodesCache,
			}),
			timedOut,
		])
		if (closure === 'timeout') {
			reasons.push('Walking the imported packages took too long.')
		} else {
			for (const name of closure.names) called.add(name)
			if (closure.computedCalls + closure.mcpCalls > 0) {
				reasons.push(
					'Imported packages pick capability names at run time or use unsupported MCP call syntax.',
				)
			}
			if (closure.unresolvedImports > 0) {
				reasons.push(
					`${closure.unresolvedImports} import(s) of other packages could not be resolved statically.`,
				)
			}
			if (closure.computedImports > 0) {
				reasons.push(
					`The app's own files have ${closure.computedImports} import(s) that cannot be followed statically (a computed \`import()\` or a file that does not parse), so what they load is unknown.`,
				)
			}
		}
	} catch (error) {
		Sentry.captureException(error, {
			tags: { scope: 'package-app-profile.scan-imports' },
			extra: { packageId: input.appPackageId },
		})
		reasons.push('Imported packages could not be scanned.')
	} finally {
		clearTimeout(timer)
	}
	const capabilities = [...called].filter(needsCapabilityDeclaration).sort()
	const undeclared = capabilities.filter((name) => !declared.has(name))
	if (undeclared.length > 0) {
		reasons.push(
			`Calls ${undeclared.map((name) => `\`${name}\``).join(', ')} without declaring them.`,
		)
	}
	if (reasons.length > 0) return { status: 'uncertain', reasons }
	return { status: 'clean', capabilities }
}

export type PackageAppProfileReconcileResult =
	| { status: 'skipped' }
	| { status: 'granted'; profileId: string; added: number }
	| { status: 'needs-approval'; profileId: string; reasons: Array<string> }
	| { status: 'missing'; missing: Array<PackageAppProfileMissing> }

type PackageAppProfileSource = Pick<
	EntitySourceRow,
	'id' | 'user_id' | 'entity_id' | 'manifest_path' | 'source_root'
>

/**
 * The package's one profile holds what every app needs, so the manifest the
 * grants are computed from carries the union of each app's declared
 * capabilities and read folders. Each app is still held at run time to its
 * own declarations.
 */
function unionPackageAppDeclarations(manifest: AuthoredPackageJson) {
	const views = listAuthoredPackageAppViews(manifest)
	const primary = views[0]?.manifest ?? manifest
	if (views.length <= 1) return { views, manifest: primary }
	const capabilities = [
		...new Set(views.flatMap((view) => declaredCapabilitiesOf(view.manifest))),
	]
	const readFolders = views.flatMap((view) =>
		declaredAppReadFolders(view.manifest),
	)
	return {
		views,
		manifest: {
			...primary,
			kody: {
				...primary.kody,
				app: {
					...primary.kody.app!,
					capabilities,
					...(readFolders.length > 0
						? { files: { ...primary.kody.app?.files, readFolders } }
						: {}),
				},
			},
		} as AuthoredPackageJson,
	}
}

/** Files any app's entry reaches; null when one app's entry cannot be read. */
async function collectAllAppEntryReachableFiles(input: {
	views: ReadonlyArray<{ manifest: AuthoredPackageJson }>
	manifest: AuthoredPackageJson
	files: Record<string, string>
	importNodesCache: ModuleImportNodesCache
}) {
	if (input.views.length <= 1) {
		return await collectAppEntryReachableFiles({
			files: input.files,
			manifest: input.manifest,
			importNodesCache: input.importNodesCache,
		})
	}
	const reachableFiles: Record<string, string> = {}
	for (const view of input.views) {
		const reachable = await collectAppEntryReachableFiles({
			files: input.files,
			manifest: view.manifest,
			importNodesCache: input.importNodesCache,
		})
		if (!reachable) return null
		Object.assign(reachableFiles, reachable.reachableFiles)
	}
	return { reachableFiles }
}

/** Scan a published app's reachable source without changing profile grants. */
export async function scanPublishedPackageAppProfile(input: {
	env: Env
	source: PackageAppProfileSource
	files: Record<string, string>
	baseUrl: string
}): Promise<PackageAppProfileScan | null> {
	const manifestText = input.files[input.source.manifest_path]
	if (typeof manifestText !== 'string') return null
	const manifest = JSON.parse(manifestText) as AuthoredPackageJson
	if (!manifest.kody?.app) return null
	return await scanPackageAppForProfile({
		manifest,
		sourceFiles: packageSourceFiles(input).files,
		appPackageId: input.source.entity_id,
		loadPackage: createSavedPackageClosureLoader({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.source.user_id,
		}),
	})
}

/**
 * Before a version of an app serves: keep its profile's grants equal to what
 * that version needs. A clean scan of a private app grants what the
 * publisher holds live, with an audit row for each new grant, and refuses the
 * publish when the publisher lacks any of it. An uncertain scan or an
 * internet-visible app grants nothing new; an owner approves instead.
 */
export async function reconcilePackageAppProfile(input: {
	env: Env
	source: PackageAppProfileSource
	publishedCommit: string
	publisherId: string
	files: Record<string, string>
	baseUrl: string
	scan?: PackageAppProfileScan
}): Promise<PackageAppProfileReconcileResult> {
	const { env, source } = input
	const db = env.APP_DB
	const orgId = source.user_id
	const packageId = source.entity_id
	const manifestText = input.files[source.manifest_path]
	if (typeof manifestText !== 'string') return { status: 'skipped' }
	const authored = JSON.parse(manifestText) as AuthoredPackageJson
	if (!authored.kody?.app) return { status: 'skipped' }
	const { views, manifest } = unionPackageAppDeclarations(authored)
	if (views.length === 0) return { status: 'skipped' }
	const savedPackage = await getSavedPackageById(db, {
		userId: orgId,
		packageId,
	})
	const own = packageSourceFiles({ source, files: input.files })
	const importNodesCache: ModuleImportNodesCache = new Map()
	const scan =
		input.scan ??
		(await scanPackageAppForProfile({
			manifest: authored,
			sourceFiles: own.files,
			appPackageId: packageId,
			importNodesCache,
			loadPackage: createSavedPackageClosureLoader({
				env,
				baseUrl: input.baseUrl,
				userId: orgId,
			}),
		}))
	const now = new Date().toISOString()
	// An uncertain scan falls back to the declared names (the outer cap), and
	// the owner approves what they reach.
	const approvalReasons =
		scan.status === 'uncertain'
			? [...scan.reasons]
			: savedPackage?.isInternetVisible
				? [
						'The app is visible on the internet, so an owner approves its access.',
					]
				: []
	// Stored credential needs still describe the serving version until this
	// one serves, so read this version's needs from the app entry's reachable files.
	const appReachable = await collectAllAppEntryReachableFiles({
		views,
		files: own.files,
		manifest,
		importNodesCache,
	})
	const rootCredentialNeeds =
		typeof own.manifestContent === 'string'
			? (
					await computeCredentialNeedsForPublishOrBackfill({
						env,
						userId: orgId,
						manifest: parseAuthoredPackageJson({
							content: own.manifestContent,
							mode: 'published',
						}),
						files: appReachable ? appReachable.reachableFiles : own.files,
						importNodesCache,
						visiting: new Set([source.id]),
					})
				).needs
			: []
	const computed = await computePackageCapabilitySet({
		env,
		ownerUserId: orgId as OwnerId,
		packageId,
		packageKodyId: savedPackage?.kodyId ?? manifest.name,
		sourceId: source.id,
		requestUrl: input.baseUrl,
		publishedCommit: input.publishedCommit,
		rootCredentialNeeds,
		sourceFiles: own.files,
		rootManifest: manifest,
		importNodesCache,
		actorPersonId: personIdFromStored(input.publisherId),
	})
	const registry = await getStaticCapabilityIndexRegistry({
		includeAdmin: true,
	})
	const readFolders = await loadPackageAppReadFolders(
		env,
		orgId as OwnerId,
		declaredAppReadFolders(manifest),
	)
	const needs = packageAppProfileNeeds({
		orgId,
		packageId,
		capabilities:
			scan.status === 'clean'
				? scan.capabilities
				: declaredCapabilitiesOf(manifest),
		surfacePermissionOf: (name) =>
			registry.capabilityMap[name]?.orgPermission ?? null,
		capabilityEntries: computed.capabilitySet.entries,
		readFolders,
		importedPackages: computed.dependencySnapshot.dependencies.flatMap(
			(dependency) =>
				dependency.packageId
					? [
							{
								packageId: dependency.packageId,
								label: dependency.packageName ?? dependency.kodyId,
							},
						]
					: [],
		),
	})
	const publisherAccess = await loadPublisherAccess({
		env,
		orgId,
		publisherId: input.publisherId,
	})
	if (!publisherAccess) {
		return {
			status: 'missing',
			missing: [{ label: 'this org', permission: 'org:read' }],
		}
	}
	const resolved = resolvePackageAppProfileNeeds({
		needs,
		publisherAccess,
		readFolders,
	})
	// Declared, not scanned: a scan can miss an aliased call, and the role is
	// one coarse grant the declared names already cap.
	const siteRoleCapabilities = declaredCapabilitiesOf(manifest).filter(
		// raw-role-comparison: opt-out (site role, not an org role)
		(name) => registry.capabilityMap[name]?.requiredRole === 'admin',
	)
	const siteRole = siteRoleCapabilities.length > 0 ? ('admin' as const) : null
	if (siteRole && !(await holdsSiteRoleLive(db, input.publisherId, siteRole))) {
		resolved.missing.push(
			...siteRoleCapabilities.map((name) => ({
				label: `\`${name}\``,
				permission: `${siteRole} site role` as const,
			})),
		)
	}
	if (resolved.missing.length > 0) {
		return { status: 'missing', missing: resolved.missing }
	}
	const { profileId } = await ensurePackageAppProfile({
		db,
		orgId,
		packageId,
		publisherId: input.publisherId,
		now,
	})
	await recordPackageAppProfileGrantNeeds({
		db,
		orgId,
		packageId,
		commit: input.publishedCommit,
		grants: resolved.grants,
		siteRole,
	})
	const notHeld =
		approvalReasons.length || readFolders.size
			? await packageAppProfileGrantsNotHeld({
					db,
					orgId,
					profileId,
					grants: resolved.grants,
				})
			: []
	for (const grant of notHeld) {
		if (grant.resourceType !== 'file') continue
		approvalReasons.push(
			packageAppFolderApprovalReason(
				grant.resourceId,
				readFolders.get(grant.resourceId)?.name,
			),
		)
	}
	if (approvalReasons.length) {
		// Publishing an approved commit again, perhaps by a new publisher, keeps
		// its approval: the new profile gets the approved grants if live.
		const approval = await getLatestPackageCapabilityApproval(db, {
			packageId,
			ownerUserId: orgId,
		})
		if (
			approval?.publishedCommit === input.publishedCommit &&
			approvalCoversProfileNeeds(approval, resolved.grants, siteRole)
		) {
			const applied = await applyApprovedPackageAppProfileGrants({
				env,
				orgId,
				packageId,
				commit: input.publishedCommit,
				approvedByUserId: approval.approvedByUserId,
				publisherId: input.publisherId,
			})
			if (applied.status === 'granted') {
				return { status: 'granted', profileId, added: applied.added }
			}
		}
		// A private app asks only for what is new: when its profile already
		// holds every grant this version needs, nothing waits for an owner.
		const asksForMore =
			savedPackage?.isInternetVisible ||
			(siteRole !== null &&
				(await loadPackageAppProfileSiteRole({ db, orgId, profileId })) !==
					siteRole) ||
			notHeld.length > 0
		if (asksForMore) {
			// Internet-visible apps wait on their held publish and capability
			// approval; a private app's owners get this review to decide.
			if (!savedPackage?.isInternetVisible) {
				await removeUndeclaredPackageAppFolderGrants({
					db,
					orgId,
					profileId,
					readFolders,
					now,
				})
				await requestPackageAppProfileReview({
					db,
					orgId,
					packageId,
					reasons: approvalReasons,
				})
			}
			return { status: 'needs-approval', profileId, reasons: approvalReasons }
		}
	}
	const added = await replacePackageAppProfileGrants({
		db,
		orgId,
		profileId,
		publisherId: input.publisherId,
		grants: resolved.grants,
		now,
	})
	await setPackageAppProfileSiteRole({ db, orgId, profileId, siteRole, now })
	await markPackageAppProfileGrantsApplied({
		db,
		orgId,
		packageId,
		commit: input.publishedCommit,
		now,
	})
	await auditAddedProfileGrants({
		env,
		orgId,
		packageId,
		profileId,
		actorUserId: input.publisherId,
		commit: input.publishedCommit,
		added,
	})
	return { status: 'granted', profileId, added: added.length }
}

/** Whether an owner's approval named every grant and site role needed now. */
function approvalCoversProfileNeeds(
	approval: { capabilitySetJson: string },
	grants: ReadonlyArray<RequestedProfileGrant>,
	siteRole: string | null,
) {
	const approved = (
		JSON.parse(approval.capabilitySetJson) as Array<CapabilitySetEntry>
	).flatMap((entry) =>
		entry.kind === 'profile-grant' && entry.profileGrant
			? [entry.profileGrant]
			: [],
	)
	const covers = (
		resourceType: string,
		resourceId: string,
		permission: string,
	) =>
		approved.some(
			(grant) =>
				grant.resourceType === resourceType &&
				grant.resourceId === resourceId &&
				grant.permissions.includes(permission),
		)
	return (
		grants.every((grant) =>
			grant.permissions.every((permission) =>
				covers(grant.resourceType, grant.resourceId, permission),
			),
		) &&
		(!siteRole || covers('site_role', siteRole, siteRole))
	)
}

async function auditAddedProfileGrants(input: {
	env: Env
	orgId: string
	packageId: string
	profileId: string
	actorUserId: string
	commit: string
	added: ReadonlyArray<RequestedProfileGrant>
}) {
	for (const grant of input.added) {
		try {
			await logOrgAuditEvent({
				env: input.env,
				orgId: input.orgId,
				action: packageAppProfileGrantAddedAuditAction,
				result: 'success',
				actorUserId: input.actorUserId,
				resourceType: 'package',
				resourceId: input.packageId,
				details: {
					profileId: input.profileId,
					commit: input.commit,
					grantResourceType: grant.resourceType,
					grantResourceId: grant.resourceId,
					permissions: grant.permissions,
				},
			})
		} catch (error) {
			console.error('package-app-profile-audit-failed', error)
		}
	}
}

/**
 * Give the app's profile the grants recorded for `commit` once an owner
 * approves its capability set. The publisher and the approver must each still
 * hold every one live; a missing one fails the approval, naming it. Visitors
 * never reach this: only people who may approve the package do.
 */
function permissionCount(grants: ReadonlyArray<RequestedProfileGrant>) {
	return grants.reduce((total, grant) => total + grant.permissions.length, 0)
}

function filterGrantsToAllowed(
	recorded: ReadonlyArray<RequestedProfileGrant>,
	allowed: ReadonlyArray<RequestedProfileGrant>,
): Array<RequestedProfileGrant> {
	const allowedPermissionsByResource = new Map<string, Set<string>>()
	for (const grant of allowed) {
		const key = `${grant.resourceType}\u0000${grant.resourceId}`
		let perms = allowedPermissionsByResource.get(key)
		if (!perms) {
			perms = new Set<string>()
			allowedPermissionsByResource.set(key, perms)
		}
		for (const permission of grant.permissions) {
			perms.add(permission)
		}
	}
	const filtered: Array<RequestedProfileGrant> = []
	for (const grant of recorded) {
		const allowedPerms = allowedPermissionsByResource.get(
			`${grant.resourceType}\u0000${grant.resourceId}`,
		)
		if (!allowedPerms) continue
		const kept = grant.permissions.filter((permission) =>
			allowedPerms.has(permission),
		)
		if (kept.length > 0) {
			filtered.push({
				resourceType: grant.resourceType,
				resourceId: grant.resourceId,
				permissions: kept,
			})
		}
	}
	return filtered
}

export async function applyApprovedPackageAppProfileGrants(input: {
	env: Env
	orgId: string
	packageId: string
	commit: string
	approvedByUserId: string
	/** The publisher of this publish, before it is recorded. */
	publisherId?: string
	/**
	 * When provided, restricts recorded grant needs to those permitted by the
	 * current app-entry import graph (so stale pre-fix records cannot over-grant).
	 */
	allowedGrants?: ReadonlyArray<RequestedProfileGrant>
}): Promise<
	| { status: 'skipped' }
	| { status: 'superseded' }
	| { status: 'unavailable' }
	| { status: 'granted'; added: number }
	| { status: 'missing'; missing: Array<PackageAppProfileMissing> }
> {
	const db = input.env.APP_DB
	const recorded = await loadPackageAppProfileGrantNeedsRecord({
		db,
		orgId: input.orgId,
		packageId: input.packageId,
		commit: input.commit,
	})
	if (!recorded) return { status: 'skipped' }
	const recordedGrants = recorded.grants
	const grants = input.allowedGrants
		? filterGrantsToAllowed(recordedGrants, input.allowedGrants)
		: recordedGrants
	const publisherId =
		input.publisherId ??
		(
			await db
				.prepare(
					`SELECT published_by_person_id FROM package_app_authority
					 WHERE package_id = ? AND owner_id = ?`,
				)
				.bind(input.packageId, input.orgId)
				.first<{ published_by_person_id: string | null }>()
		)?.published_by_person_id?.trim()
	if (!publisherId) return { status: 'unavailable' }
	const profile = await loadPackageAppProfile({
		db,
		orgId: input.orgId,
		packageId: input.packageId,
		publisherId,
	})
	if (profile.status !== 'ready') return { status: 'unavailable' }
	const missing: Array<PackageAppProfileMissing> = []
	const publisherAccess = grants.length
		? await loadPublisherAccess({
				env: input.env,
				orgId: input.orgId,
				publisherId,
			})
		: null
	// The app is the publisher's run. Approving that run doesn't give the
	// approver Use of the publisher's personal credentials.
	const grantsForApprover = grants.map((grant) => {
		const personalUse =
			grant.resourceType === 'credential'
				? publisherAccess?.personalCredentialUse.get(grant.resourceId)
				: undefined
		return personalUse
			? {
					...grant,
					permissions: grant.permissions.filter(
						(permission) => permission !== personalUse,
					),
				}
			: grant
	})
	// With nothing to grant there is no access to check, so an approver
	// outside the org (a package collaborator) can still approve.
	if (grants.length > 0) {
		const approverAccess =
			input.approvedByUserId === publisherId
				? publisherAccess
				: await loadPublisherAccess({
						env: input.env,
						orgId: input.orgId,
						publisherId: input.approvedByUserId,
					})
		const folderGrants = grants.filter((grant) => grant.resourceType === 'file')
		const readFolders = await loadPackageAppReadFolders(
			input.env,
			input.orgId as OwnerId,
			folderGrants.map((grant) => ({ id: grant.resourceId })),
		)
		if (folderGrants.length && approverAccess && !approverAccess.isOwner) {
			const newFolderGrants = await packageAppProfileGrantsNotHeld({
				db,
				orgId: input.orgId,
				profileId: profile.profileId,
				grants: folderGrants,
			})
			for (const grant of newFolderGrants) {
				missing.push({
					label: `org owner approval for ${packageAppFolderLabel(grant.resourceId)}`,
					permission: 'file:read',
				})
			}
		}
		for (const [access, required, labelPrefix] of [
			[publisherAccess, grants, ''],
			[approverAccess, grantsForApprover, 'approver: '],
		] as const) {
			if (!access) {
				missing.push({
					label: `${labelPrefix}this org`,
					permission: 'org:read',
				})
				continue
			}
			missing.push(
				...packageAppProfileGrantsMissing({
					orgId: input.orgId,
					grants: required,
					access,
					labelPrefix,
					readFolders,
				}),
			)
		}
	}
	const siteRole = await loadPackageAppProfileSiteRoleNeed({
		db,
		orgId: input.orgId,
		packageId: input.packageId,
		commit: input.commit,
	})
	if (siteRole) {
		for (const [personId, labelPrefix] of [
			[publisherId, ''],
			[input.approvedByUserId, 'approver: '],
		] as const) {
			if (!(await holdsSiteRoleLive(db, personId, siteRole))) {
				missing.push({
					label: `${labelPrefix}this site`,
					permission: `${siteRole} site role`,
				})
			}
		}
	}
	if (missing.length > 0) return { status: 'missing', missing }
	const added = await replacePackageAppProfileGrants(
		{
			db,
			orgId: input.orgId,
			profileId: profile.profileId,
			publisherId,
			grants,
			now: new Date().toISOString(),
		},
		{
			packageId: input.packageId,
			commit: input.commit,
			grantsJson: recorded.json,
			siteRole,
			keepReview: permissionCount(grants) !== permissionCount(recordedGrants),
		},
	)
	if (!added) return { status: 'superseded' }
	await auditAddedProfileGrants({
		env: input.env,
		orgId: input.orgId,
		packageId: input.packageId,
		profileId: profile.profileId,
		actorUserId: input.approvedByUserId,
		commit: input.commit,
		added,
	})
	return { status: 'granted', added: added.length }
}

/**
 * A first publish reconciles once the package exists and its creator holds
 * their creator grant, so it can rely on that access. A missing grant fails
 * the save, which rolls the new package back.
 */
export async function reconcileFirstPublishedPackageAppProfile(input: {
	env: Env
	baseUrl: string
	source: EntitySourceRow
	files: Record<string, string>
	creatorUserId: string
}) {
	const { env, source } = input
	const commit = source.published_commit
	if (source.entity_kind !== 'package' || !commit) return
	const scope = { orgId: source.user_id, packageId: source.entity_id }
	const publisherId = await resolvePackageAppPublishingPerson({
		db: env.APP_DB,
		scope,
		personId: input.creatorUserId,
	})
	if (
		!publisherId ||
		(await packageAppProfileIsCurrent({
			db: env.APP_DB,
			scope,
			personId: publisherId,
			commit,
		}))
	) {
		return
	}
	const profile = await reconcilePackageAppProfile({
		env,
		source,
		publishedCommit: commit,
		publisherId,
		files: input.files,
		baseUrl: input.baseUrl,
	})
	if (profile.status === 'missing') {
		throw new PackageAppProfileGrantsMissingError({ missing: profile.missing })
	}
}

const packageAppProfileGrantAddedAuditAction = 'package_app.profile_grant.added'
