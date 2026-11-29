import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Publish-time half of the package app profile (ADR 0104): the static scan
 * that may grant access, and the reconcile finalize runs before a version
 * serves. Kept apart from the runtime half so the app runtime does not load
 * the scanner and the capability-set builder.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	computeCredentialNeedsClosure,
	packageSourceFiles,
} from '#worker/credentials/credential-needs-closure.ts'
import {
	listScannableModulePaths,
	parseModule,
} from '#worker/credentials/module-placeholder-scan.ts'
import { getStaticRegistry } from '#worker/mcp/capabilities/registry.ts'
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
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { declaredCapabilitiesOf } from './package-app-effective-capabilities.ts'
import type { RequestedProfileGrant } from '#worker/profiles/rules.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	packageAppProfileIsCurrent,
	resolvePackageAppPublishingPerson,
} from './package-app-authority.ts'
import {
	ensurePackageAppProfile,
	isPackageAppProfileEnabled,
	loadPackageAppProfile,
	holdsSiteRoleLive,
	loadPackageAppProfileGrantNeeds,
	loadPackageAppProfileSiteRoleNeed,
	setPackageAppProfileSiteRole,
	markPackageAppProfileGrantsApplied,
	packageAppProfileGrantsMissing,
	loadPublisherAccess,
	PackageAppProfileGrantsMissingError,
	recordPackageAppProfileGrantNeeds,
	packageAppProfileNeeds,
	type PackageAppProfileMissing,
	replacePackageAppProfileGrants,
	resolvePackageAppProfileNeeds,
} from './package-app-profile.ts'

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
export const scanPackageAppForProfile = Effect.fn(
	'package-app-profile-publish.scanPackageAppForProfile',
)(function* (input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	appPackageId: string
	loadPackage: ClosurePackageLoader
	budgetMs?: number
}): Effect.fn.Return<PackageAppProfileScan, unknown> {
	const declared = new Set(declaredCapabilitiesOf(input.manifest))
	const reasons: Array<string> = []
	const called = new Set<string>()
	const modulePaths = yield* legacy('listScannableModulePaths', () =>
		listScannableModulePaths(input.sourceFiles),
	)
	for (const path of modulePaths.sort()) {
		const source = input.sourceFiles[path]
		if (typeof source !== 'string') continue
		const parsed = yield* legacy('parseModule', () => parseModule(source))
		if (!parsed) {
			reasons.push(`\`${path}\` could not be parsed.`)
			continue
		}
		const calls = collectModuleKodyCalls(parsed)
		for (const name of calls.names) called.add(name)
		if (calls.computedCalls + calls.mcpCalls > 0) {
			reasons.push(`\`${path}\` picks capability names at run time.`)
		}
	}
	yield* legacy('scanPackageAppImportClosure', () =>
		scanPackageAppImportClosure({
			appPackageId: input.appPackageId,
			appFiles: input.sourceFiles,
			loadPackage: input.loadPackage,
		}),
	).pipe(
		Effect.timeoutOption(Duration.millis(input.budgetMs ?? 5_000)),
		Effect.flatMap((result) =>
			Effect.sync(() => {
				if (Option.isNone(result)) {
					reasons.push('Walking the imported packages took too long.')
					return
				}
				const closure = result.value
				for (const name of closure.names) called.add(name)
				if (closure.computedCalls + closure.mcpCalls > 0) {
					reasons.push('Imported packages pick capability names at run time.')
				}
				if (closure.unresolvedImports > 0) {
					reasons.push(
						`${closure.unresolvedImports} import(s) could not be resolved statically.`,
					)
				}
			}),
		),
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				Sentry.captureException(Cause.squash(cause), {
					tags: { scope: 'package-app-profile.scan-imports' },
					extra: { packageId: input.appPackageId },
				})
				reasons.push('Imported packages could not be scanned.')
			}),
		),
	)
	const capabilities = [...called].filter(needsCapabilityDeclaration).sort()
	const undeclared = capabilities.filter((name) => !declared.has(name))
	if (undeclared.length > 0) {
		reasons.push(
			`Calls ${undeclared.map((name) => `\`${name}\``).join(', ')} without declaring them.`,
		)
	}
	if (reasons.length > 0) return { status: 'uncertain', reasons }
	return { status: 'clean', capabilities }
})

export type PackageAppProfileReconcileResult =
	| { status: 'skipped' }
	| { status: 'granted'; profileId: string; added: number }
	| { status: 'needs-approval'; profileId: string; reasons: Array<string> }
	| { status: 'missing'; missing: Array<PackageAppProfileMissing> }

/**
 * Before a version of an app serves: keep its profile's grants equal to what
 * that version needs. A clean scan of a private app grants what the
 * publisher holds live, with an audit row for each new grant, and refuses the
 * publish when the publisher lacks any of it. An uncertain scan or an
 * internet-visible app grants nothing new; an owner approves instead.
 */
export const reconcilePackageAppProfile = Effect.fn(
	'package-app-profile-publish.reconcilePackageAppProfile',
)(function* (input: {
	env: Env
	source: {
		id: string
		user_id: string
		entity_id: string
		manifest_path: string
		source_root: string
	}
	publishedCommit: string
	publisherId: string
	files: Record<string, string>
	baseUrl: string
}): Effect.fn.Return<PackageAppProfileReconcileResult, unknown> {
	const { env, source } = input
	const db = env.APP_DB
	const orgId = source.user_id
	const packageId = source.entity_id
	const manifestText = input.files[source.manifest_path]
	if (typeof manifestText !== 'string') return { status: 'skipped' }
	const manifest = yield* Effect.try({
		try: () => JSON.parse(manifestText) as AuthoredPackageJson,
		catch: (error) => error,
	})
	if (!manifest.kody?.app) return { status: 'skipped' }
	if (
		!(yield* isPackageAppProfileEnabled({
			db,
			orgId,
			publisherId: input.publisherId,
		}))
	) {
		return { status: 'skipped' }
	}
	const savedPackage = yield* legacy('getSavedPackageById', () =>
		getSavedPackageById(db, {
			userId: orgId,
			packageId,
		}),
	)
	const scan = yield* scanPackageAppForProfile({
		manifest,
		sourceFiles: input.files,
		appPackageId: packageId,
		loadPackage: createSavedPackageClosureLoader({
			env,
			baseUrl: input.baseUrl,
			userId: orgId,
		}),
	})
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	// An uncertain scan falls back to the declared names (the outer cap), and
	// the owner approves what they reach.
	const approvalReasons =
		scan.status === 'uncertain'
			? scan.reasons
			: savedPackage?.isInternetVisible
				? [
						'The app is visible on the internet, so an owner approves its access.',
					]
				: null
	// Stored credential needs still describe the serving version until this
	// one serves, so read this version's needs from its files.
	const own = packageSourceFiles({ source, files: input.files })
	const computeRootCredentialNeeds = (manifestContent: string) =>
		Effect.gen(function* () {
			const manifest = yield* Effect.try({
				try: () =>
					parseAuthoredPackageJson({
						content: manifestContent,
						mode: 'published',
					}),
				catch: (error) => error,
			})
			const closure = yield* legacy('computeCredentialNeedsClosure', () =>
				computeCredentialNeedsClosure({
					env,
					userId: orgId,
					manifest,
					files: own.files,
					visiting: new Set([source.id]),
				}),
			)
			return closure.needs
		})
	const rootCredentialNeeds =
		typeof own.manifestContent === 'string'
			? yield* computeRootCredentialNeeds(own.manifestContent)
			: []
	const computed = yield* legacy('computePackageCapabilitySet', () =>
		computePackageCapabilitySet({
			env,
			ownerUserId: orgId as OwnerId,
			packageId,
			packageKodyId: savedPackage?.kodyId ?? manifest.name,
			sourceId: source.id,
			requestUrl: input.baseUrl,
			publishedCommit: input.publishedCommit,
			rootCredentialNeeds,
		}),
	)
	const registry = yield* legacy('getStaticRegistry', () => getStaticRegistry())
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
	const publisherAccess = yield* loadPublisherAccess({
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
	const resolved = resolvePackageAppProfileNeeds({ needs, publisherAccess })
	// Declared, not scanned: a scan can miss an aliased call, and the role is
	// one coarse grant the declared names already cap.
	const siteRoleCapabilities = declaredCapabilitiesOf(manifest).filter(
		(name) => registry.capabilityMap[name]?.requiredRole === 'admin',
	)
	const siteRole = siteRoleCapabilities.length > 0 ? ('admin' as const) : null
	if (
		siteRole &&
		!(yield* holdsSiteRoleLive(db, input.publisherId, siteRole))
	) {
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
	const { profileId } = yield* ensurePackageAppProfile({
		db,
		orgId,
		packageId,
		publisherId: input.publisherId,
		now,
	})
	yield* recordPackageAppProfileGrantNeeds({
		db,
		orgId,
		packageId,
		commit: input.publishedCommit,
		grants: resolved.grants,
		siteRole,
	})
	if (approvalReasons) {
		// Publishing an approved commit again, perhaps by a new publisher, keeps
		// its approval: the new profile gets the approved grants if live.
		const approval = yield* legacy('getLatestPackageCapabilityApproval', () =>
			getLatestPackageCapabilityApproval(db, {
				packageId,
				ownerUserId: orgId,
			}),
		)
		if (
			approval?.publishedCommit === input.publishedCommit &&
			(yield* Effect.try({
				try: () =>
					approvalCoversProfileNeeds(approval, resolved.grants, siteRole),
				catch: (error) => error,
			}))
		) {
			const applied = yield* applyApprovedPackageAppProfileGrants({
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
		return { status: 'needs-approval', profileId, reasons: approvalReasons }
	}
	const added = yield* replacePackageAppProfileGrants({
		db,
		orgId,
		profileId,
		publisherId: input.publisherId,
		grants: resolved.grants,
		now,
	})
	yield* setPackageAppProfileSiteRole({ db, orgId, profileId, siteRole, now })
	yield* markPackageAppProfileGrantsApplied({ db, orgId, packageId, now })
	yield* auditAddedProfileGrants({
		env,
		orgId,
		packageId,
		profileId,
		actorUserId: input.publisherId,
		commit: input.publishedCommit,
		added,
	})
	return { status: 'granted', profileId, added: added.length }
})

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

const auditAddedProfileGrants = Effect.fnUntraced(function* (input: {
	env: Env
	orgId: string
	packageId: string
	profileId: string
	actorUserId: string
	commit: string
	added: ReadonlyArray<RequestedProfileGrant>
}) {
	for (const grant of input.added) {
		yield* legacy('logOrgAuditEvent', () =>
			logOrgAuditEvent({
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
			}),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.error('package-app-profile-audit-failed', error)
				}),
			),
		)
	}
})

/**
 * Give the app's profile the grants recorded for `commit` once an owner
 * approves its capability set. The publisher and the approver must each still
 * hold every one live; a missing one fails the approval, naming it. Visitors
 * never reach this: only people who may approve the package do.
 */
export const applyApprovedPackageAppProfileGrants = Effect.fn(
	'package-app-profile-publish.applyApprovedPackageAppProfileGrants',
)(function* (input: {
	env: Env
	orgId: string
	packageId: string
	commit: string
	approvedByUserId: string
	/** The publisher of this publish, before it is recorded. */
	publisherId?: string
}): Effect.fn.Return<
	| { status: 'skipped' }
	| { status: 'unavailable' }
	| { status: 'granted'; added: number }
	| { status: 'missing'; missing: Array<PackageAppProfileMissing> },
	unknown
> {
	const db = input.env.APP_DB
	const grants = yield* loadPackageAppProfileGrantNeeds({
		db,
		orgId: input.orgId,
		packageId: input.packageId,
		commit: input.commit,
	})
	if (!grants) return { status: 'skipped' }
	const publisherId =
		input.publisherId ??
		(yield* d1('package_app_profile_publish.load_publisher', () =>
			db
				.prepare(
					`SELECT published_by_person_id FROM package_app_authority
					 WHERE package_id = ? AND owner_id = ?`,
				)
				.bind(input.packageId, input.orgId)
				.first<{ published_by_person_id: string | null }>(),
		))?.published_by_person_id?.trim()
	if (!publisherId) return { status: 'unavailable' }
	const profile = yield* loadPackageAppProfile({
		db,
		orgId: input.orgId,
		packageId: input.packageId,
		publisherId,
	})
	if (profile.status !== 'ready') return { status: 'unavailable' }
	const missing: Array<PackageAppProfileMissing> = []
	// With nothing to grant there is no access to check, so an approver
	// outside the org (a package collaborator) can still approve.
	const holders =
		grants.length === 0
			? []
			: ([
					[publisherId, ''],
					[input.approvedByUserId, 'approver: '],
				] as const)
	for (const [personId, labelPrefix] of holders) {
		const access = yield* loadPublisherAccess({
			env: input.env,
			orgId: input.orgId,
			publisherId: personId,
		})
		if (!access) {
			missing.push({ label: `${labelPrefix}this org`, permission: 'org:read' })
			continue
		}
		missing.push(
			...packageAppProfileGrantsMissing({
				orgId: input.orgId,
				grants,
				access,
				labelPrefix,
			}),
		)
	}
	const siteRole = yield* loadPackageAppProfileSiteRoleNeed({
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
			if (!(yield* holdsSiteRoleLive(db, personId, siteRole))) {
				missing.push({
					label: `${labelPrefix}this site`,
					permission: `${siteRole} site role`,
				})
			}
		}
	}
	if (missing.length > 0) return { status: 'missing', missing }
	const added = yield* replacePackageAppProfileGrants({
		db,
		orgId: input.orgId,
		profileId: profile.profileId,
		publisherId,
		grants,
		now: new Date(yield* Clock.currentTimeMillis).toISOString(),
	})
	yield* setPackageAppProfileSiteRole({
		db,
		orgId: input.orgId,
		profileId: profile.profileId,
		siteRole,
		now: new Date(yield* Clock.currentTimeMillis).toISOString(),
	})
	yield* markPackageAppProfileGrantsApplied({
		db,
		orgId: input.orgId,
		packageId: input.packageId,
		now: new Date(yield* Clock.currentTimeMillis).toISOString(),
	})
	yield* auditAddedProfileGrants({
		env: input.env,
		orgId: input.orgId,
		packageId: input.packageId,
		profileId: profile.profileId,
		actorUserId: input.approvedByUserId,
		commit: input.commit,
		added,
	})
	return { status: 'granted', added: added.length }
})

/**
 * A first publish reconciles once the package exists and its creator holds
 * their creator grant, so it can rely on that access. A missing grant fails
 * the save, which rolls the new package back.
 */
export const reconcileFirstPublishedPackageAppProfile = Effect.fn(
	'package-app-profile-publish.reconcileFirstPublishedPackageAppProfile',
)(function* (input: {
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
	const publisherId = yield* resolvePackageAppPublishingPerson({
		db: env.APP_DB,
		scope,
		personId: input.creatorUserId,
	})
	if (
		!publisherId ||
		(yield* packageAppProfileIsCurrent({
			db: env.APP_DB,
			scope,
			personId: publisherId,
			commit,
		}))
	) {
		return
	}
	const profile = yield* reconcilePackageAppProfile({
		env,
		source,
		publishedCommit: commit,
		publisherId,
		files: input.files,
		baseUrl: input.baseUrl,
	})
	if (profile.status === 'missing') {
		return yield* Effect.fail(
			new PackageAppProfileGrantsMissingError({ missing: profile.missing }),
		)
	}
})

export const packageAppProfileGrantAddedAuditAction =
	'package_app.profile_grant.added'
