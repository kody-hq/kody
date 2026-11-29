/**
 * The hidden profile a package app acts as (ADR 0103). Every app acts as one
 * profile in its owning org, derived from its publisher: the profile's acting
 * person is the publisher, so it never reaches more than the publisher holds
 * live. Nobody picks or sees it. Publish keeps its grants equal to what the
 * published version needs, and only from a clean static scan of that commit;
 * nothing is ever granted from what a run did.
 */
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	checkOrgWide,
	checkPermission,
	computeEffectivePermissions,
	surfacePermissionList,
	type EffectivePermissions,
	type OrgResource,
	type SurfacePermission,
} from '#worker/authorization/authorize.ts'
import {
	listScannableModulePaths,
	parseModule,
} from '#worker/credentials/module-placeholder-scan.ts'
import { getStaticRegistry } from '#worker/mcp/capabilities/registry.ts'
import { logOrgAuditEvent } from '#worker/orgs/org-audit.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	collectModuleKodyCalls,
	needsCapabilityDeclaration,
} from '#worker/package-codemods/codemods/0017-detect-package-app-visitor-authority.ts'
import {
	type ClosurePackageLoader,
	createSavedPackageClosureLoader,
	scanPackageAppImportClosure,
} from '#worker/package-codemods/package-app-capability-closure.ts'
import type { CapabilitySetEntry } from '#worker/package-capabilities/capability-set.ts'
import { computePackageCapabilitySet } from '#worker/package-capabilities/compute-package-capability-set.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { isProfilesEnabledFor } from '#worker/profiles/flag.ts'
import {
	isProfileOrgLevelPermission,
	type ProfileGrantResourceType,
	type ProfileRow,
	type RequestedProfileGrant,
} from '#worker/profiles/rules.ts'
import { loadProfileChain, loadProfileGrants } from '#worker/profiles/store.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { declaredCapabilitiesOf } from './package-app-effective-capabilities.ts'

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
}): Promise<PackageAppProfileScan> {
	const declared = new Set(declaredCapabilitiesOf(input.manifest))
	const reasons: Array<string> = []
	const called = new Set<string>()
	for (const path of (
		await listScannableModulePaths(input.sourceFiles)
	).sort()) {
		const source = input.sourceFiles[path]
		if (typeof source !== 'string') continue
		const parsed = await parseModule(source)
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
	let timer: ReturnType<typeof setTimeout> | undefined
	const timedOut = new Promise<'timeout'>((resolve) => {
		timer = setTimeout(() => resolve('timeout'), input.budgetMs ?? 5_000)
	})
	try {
		const closure = await Promise.race([
			scanPackageAppImportClosure({
				appPackageId: input.appPackageId,
				appFiles: input.sourceFiles,
				loadPackage: input.loadPackage,
			}),
			timedOut,
		])
		if (closure === 'timeout') {
			reasons.push('Walking the imported packages took too long.')
		} else {
			for (const name of closure.names) called.add(name)
			if (closure.computedCalls + closure.mcpCalls > 0) {
				reasons.push('Imported packages pick capability names at run time.')
			}
			if (closure.unresolvedImports > 0) {
				reasons.push(
					`${closure.unresolvedImports} import(s) could not be resolved statically.`,
				)
			}
		}
	} catch {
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

/** One grant the app's profile needs, with what to call it in errors. */
export type PackageAppProfileNeed = RequestedProfileGrant & {
	orgId: string
	label: string
	/**
	 * Org-level needs come from a capability's surface permission: any one of
	 * these alternatives is enough.
	 */
	alternatives?: ReadonlyArray<OrgPermission>
}

function credentialPermission(kind: string | undefined): OrgPermission {
	return kind === 'oauth' || kind === 'mcp' ? 'integration:use' : 'secret:use'
}

/**
 * What the version needs, from the clean scan and its capability set: the
 * surface permission of each capability it calls (declared names stay the
 * outer cap at run time), the credentials and package storage its capability
 * set reaches, and the packages it imports.
 */
export function packageAppProfileNeeds(input: {
	orgId: string
	packageId: string
	capabilities: ReadonlyArray<string>
	surfacePermissionOf: (name: string) => SurfacePermission | null
	capabilityEntries: ReadonlyArray<CapabilitySetEntry>
	importedPackages: ReadonlyArray<{ packageId: string; label: string }>
}): Array<PackageAppProfileNeed> {
	const needs: Array<PackageAppProfileNeed> = []
	for (const name of input.capabilities) {
		const surface = input.surfacePermissionOf(name)
		if (!surface) continue
		const alternatives = surfacePermissionList(surface)
		const [first] = alternatives
		if (!first) continue
		needs.push({
			resourceType: 'org',
			resourceId: input.orgId,
			orgId: input.orgId,
			permissions: [first],
			label: `\`${name}\``,
			alternatives,
		})
	}
	for (const entry of input.capabilityEntries) {
		if (entry.kind === 'credential' && entry.credentialId) {
			needs.push({
				resourceType: 'credential',
				resourceId: entry.credentialId,
				orgId: input.orgId,
				permissions: [credentialPermission(entry.credentialKind)],
				label: `credential "${entry.name ?? entry.credentialId}"`,
			})
		}
		if (entry.kind === 'storage' && entry.storageId) {
			needs.push({
				resourceType: 'package',
				resourceId: entry.storageId,
				orgId: input.orgId,
				permissions: ['package:read', 'package:write'],
				label: `storage of package ${entry.storageId}`,
			})
		}
	}
	for (const imported of input.importedPackages) {
		if (imported.packageId === input.packageId) continue
		needs.push({
			resourceType: 'package',
			resourceId: imported.packageId,
			orgId: input.orgId,
			permissions: ['package:execute'],
			label: `package ${imported.label}`,
		})
	}
	return needs
}

export type PackageAppProfileMissing = {
	label: string
	permission: OrgPermission
}

/**
 * Resolves each need against what the publisher holds live: the grants the
 * profile gets (merged per resource), what the publisher lacks, and the
 * capabilities a profile cannot hold at all. A capability whose surface
 * permission a concrete grant already covers needs nothing more (a profile
 * passes an org-wide surface check through any concrete grant of that
 * permission). Otherwise it gets an org-level grant only from the profile
 * org-level allowlist (ADR 0092); anything wider stays ungranted, so the call
 * is denied at run time.
 */
export function resolvePackageAppProfileNeeds(input: {
	needs: ReadonlyArray<PackageAppProfileNeed>
	publisherAccess: EffectivePermissions
}): {
	grants: Array<RequestedProfileGrant>
	missing: Array<PackageAppProfileMissing>
	ungranted: Array<string>
} {
	const byResource = new Map<
		string,
		{
			type: ProfileGrantResourceType
			id: string
			permissions: Set<OrgPermission>
		}
	>()
	const missing: Array<PackageAppProfileMissing> = []
	const ungranted: Array<string> = []
	const concretePermissions = new Set<OrgPermission>()
	const add = (
		type: ProfileGrantResourceType,
		id: string,
		permission: OrgPermission,
	) => {
		const key = `${type}:${id}`
		const entry = byResource.get(key) ?? { type, id, permissions: new Set() }
		entry.permissions.add(permission)
		byResource.set(key, entry)
		if (type !== 'org') concretePermissions.add(permission)
	}
	for (const need of input.needs) {
		if (need.resourceType === 'org') continue
		const resource = {
			type: need.resourceType,
			id: need.resourceId,
			orgId: need.orgId as OwnerId,
			label: need.label,
		} as OrgResource
		for (const permission of need.permissions) {
			if (
				checkPermission(input.publisherAccess, permission, resource).allowed
			) {
				add(need.resourceType, need.resourceId, permission)
			} else {
				missing.push({ label: need.label, permission })
			}
		}
	}
	for (const need of input.needs) {
		if (need.resourceType !== 'org') continue
		const alternatives = need.alternatives ?? need.permissions
		if (
			alternatives.some((permission) => concretePermissions.has(permission))
		) {
			continue
		}
		const allowed = alternatives.filter(isProfileOrgLevelPermission)
		if (allowed.length === 0) {
			ungranted.push(need.label)
			continue
		}
		const held = allowed.filter(
			(permission) => checkOrgWide(input.publisherAccess, permission).allowed,
		)
		if (held.length === 0) {
			missing.push({ label: need.label, permission: allowed[0]! })
			continue
		}
		for (const permission of held) add('org', need.resourceId, permission)
	}
	return {
		grants: [...byResource.values()].map((entry) => ({
			resourceType: entry.type,
			resourceId: entry.id,
			permissions: [...entry.permissions].sort(),
		})),
		missing,
		ungranted,
	}
}

export class PackageAppProfileGrantsMissingError extends Error {
	readonly missing: Array<PackageAppProfileMissing>
	constructor(input: { missing: Array<PackageAppProfileMissing> }) {
		const lines = input.missing.map(
			(item) => `- ${item.permission} for ${item.label}`,
		)
		super(
			[
				'This app version needs access its publisher (you) does not have, so it was not published:',
				...lines,
				'Ask an owner of this org to give that access to the publisher, or remove what needs it, then publish again.',
			].join('\n'),
		)
		this.name = 'PackageAppProfileGrantsMissingError'
		this.missing = input.missing
	}
}

/** The publisher's request in the owning org, or null when they cannot act there. */
export async function loadPublisherRequest(input: {
	db: D1Database
	orgId: string
	publisherId: string
	username?: string
}) {
	const binding = await loadOrgBindingForOrg(
		input.db,
		input.publisherId,
		input.orgId,
	)
	if (!binding?.role) return null
	return deriveRequestContext({
		user: {
			userId: personIdFromStored(input.publisherId),
			username: input.username,
		},
		source: { kind: 'package-app' },
		orgBinding: binding,
	})
}

export async function loadPublisherAccess(input: {
	env: Env
	orgId: string
	publisherId: string
}) {
	const request = await loadPublisherRequest({
		db: input.env.APP_DB,
		orgId: input.orgId,
		publisherId: input.publisherId,
	})
	if (!request) return null
	return await computeEffectivePermissions({ env: input.env, request })
}

export async function isPackageAppProfileEnabled(input: {
	db: D1Database
	orgId: string
	publisherId: string
}) {
	return await isProfilesEnabledFor(input.db, input.publisherId, input.orgId)
}

const profileInsertColumns = `id, org_id, owner_kind, acting_user_id, parent_profile_id, name,
	depth, expires_at, revoked_at, revoked_by_user_id, created_by_user_id,
	created_by_profile_id, created_at, updated_at, package_app_id`

/**
 * The app's live profile for `publisherId`, created when missing. A profile
 * of an earlier publisher is revoked, so a new publisher never inherits
 * grants someone else's access backed.
 */
export async function ensurePackageAppProfile(input: {
	db: D1Database
	orgId: string
	packageId: string
	publisherId: string
	now: string
}): Promise<{ profileId: string; created: boolean }> {
	const { db } = input
	const live = await db
		.prepare(
			`SELECT id, acting_user_id, org_id FROM profiles
			 WHERE package_app_id = ? AND revoked_at IS NULL`,
		)
		.bind(input.packageId)
		.first<{ id: string; acting_user_id: string; org_id: string }>()
	if (
		live &&
		live.acting_user_id === input.publisherId &&
		live.org_id === input.orgId
	) {
		await setAuthorityProfile(db, input, live.id)
		return { profileId: live.id, created: false }
	}
	const profileId = `prf_${crypto.randomUUID().replaceAll('-', '')}`
	const statements: Array<D1PreparedStatement> = []
	if (live) {
		statements.push(
			db
				.prepare(
					`UPDATE profiles SET revoked_at = ?, revoked_by_user_id = ?, updated_at = ?
					 WHERE id = ? AND revoked_at IS NULL`,
				)
				.bind(input.now, input.publisherId, input.now, live.id),
		)
	}
	statements.push(
		db
			.prepare(
				`INSERT INTO profiles (${profileInsertColumns})
				 VALUES (?, ?, 'person', ?, NULL, ?, 1, NULL, NULL, NULL, ?, NULL, ?, ?, ?)`,
			)
			.bind(
				profileId,
				input.orgId,
				input.publisherId,
				`app ${input.packageId} ${input.now}`,
				input.publisherId,
				input.now,
				input.now,
				input.packageId,
			),
	)
	await db.batch(statements)
	await setAuthorityProfile(db, input, profileId)
	return { profileId, created: true }
}

async function setAuthorityProfile(
	db: D1Database,
	input: { orgId: string; packageId: string; now: string },
	profileId: string,
) {
	await db
		.prepare(
			`INSERT INTO package_app_authority (package_id, owner_id, profile_id, updated_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(package_id) DO UPDATE SET
				owner_id = excluded.owner_id,
				profile_id = excluded.profile_id,
				updated_at = excluded.updated_at`,
		)
		.bind(input.packageId, input.orgId, profileId, input.now)
		.run()
}

/**
 * Replace the profile's grants with `grants`. Returns what was added (a
 * permission on a resource the profile did not hold), for the audit.
 */
export async function replacePackageAppProfileGrants(input: {
	db: D1Database
	orgId: string
	profileId: string
	publisherId: string
	grants: ReadonlyArray<RequestedProfileGrant>
	now: string
}): Promise<Array<RequestedProfileGrant>> {
	const { db } = input
	const current =
		(
			await loadProfileGrants(db, {
				orgId: input.orgId,
				profileIds: [input.profileId],
			})
		).get(input.profileId) ?? []
	const held = new Map<string, Set<string>>()
	for (const grant of current) {
		const key = `${grant.resourceType}:${grant.resourceId}`
		const set = held.get(key) ?? new Set<string>()
		for (const permission of grant.permissions) set.add(permission)
		held.set(key, set)
	}
	const added: Array<RequestedProfileGrant> = []
	for (const grant of input.grants) {
		const have = held.get(`${grant.resourceType}:${grant.resourceId}`)
		const fresh = grant.permissions.filter(
			(permission) => !have?.has(permission),
		)
		if (fresh.length > 0) added.push({ ...grant, permissions: fresh })
	}
	const statements: Array<D1PreparedStatement> = [
		db
			.prepare(
				`UPDATE grants SET deleted_at = ?, updated_at = ?
				 WHERE org_id = ? AND subject_type = 'profile' AND subject_id = ?
				   AND deleted_at IS NULL`,
			)
			.bind(input.now, input.now, input.orgId, input.profileId),
	]
	for (const grant of input.grants) {
		const grantId = `grant_${crypto.randomUUID()}`
		statements.push(
			db
				.prepare(
					`INSERT INTO grants (
						id, org_id, resource_type, resource_id, subject_type, subject_id,
						preset, created_by_user_id, created_at, updated_at, origin, expires_at
					) VALUES (?, ?, ?, ?, 'profile', ?, NULL, ?, ?, ?, 'manual', NULL)`,
				)
				.bind(
					grantId,
					input.orgId,
					grant.resourceType,
					grant.resourceId,
					input.profileId,
					input.publisherId,
					input.now,
					input.now,
				),
			...grant.permissions.map((permission) =>
				db
					.prepare(
						`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
					)
					.bind(grantId, permission),
			),
		)
	}
	await db.batch(statements)
	return added
}

export type PackageAppProfileState =
	| { status: 'ready'; profileId: string; chain: Array<string> }
	| { status: 'unavailable' }

/**
 * The live profile an app acts as for `publisherId`: recorded on the app,
 * marked for this package, in the owning org, acting for the publisher, and
 * neither revoked nor expired. Anything else is unavailable, never a person.
 */
export async function loadPackageAppProfile(input: {
	db: D1Database
	orgId: string
	packageId: string
	publisherId: string
	now?: string
}): Promise<PackageAppProfileState> {
	const row = await input.db
		.prepare(
			`SELECT profile_id FROM package_app_authority
			 WHERE package_id = ? AND owner_id = ?`,
		)
		.bind(input.packageId, input.orgId)
		.first<{ profile_id: string | null }>()
	const profileId = row?.profile_id?.trim()
	if (!profileId) return { status: 'unavailable' }
	const chain: Array<ProfileRow> = await loadProfileChain(input.db, {
		orgId: input.orgId,
		profileId,
	})
	const self = chain.at(-1)
	const now = input.now ?? new Date().toISOString()
	if (
		chain.length !== 1 ||
		!self ||
		self.id !== profileId ||
		self.package_app_id !== input.packageId ||
		self.acting_user_id !== input.publisherId ||
		self.revoked_at ||
		(self.expires_at && self.expires_at <= now)
	) {
		return { status: 'unavailable' }
	}
	return { status: 'ready', profileId, chain: [profileId] }
}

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
export async function reconcilePackageAppProfile(input: {
	env: Env
	source: {
		id: string
		user_id: string
		entity_id: string
		manifest_path: string
	}
	publishedCommit: string
	publisherId: string
	files: Record<string, string>
	baseUrl: string
}): Promise<PackageAppProfileReconcileResult> {
	const { env, source } = input
	const db = env.APP_DB
	const orgId = source.user_id
	const packageId = source.entity_id
	const manifestText = input.files[source.manifest_path]
	if (typeof manifestText !== 'string') return { status: 'skipped' }
	const manifest = JSON.parse(manifestText) as AuthoredPackageJson
	if (!manifest.kody?.app) return { status: 'skipped' }
	if (
		!(await isPackageAppProfileEnabled({
			db,
			orgId,
			publisherId: input.publisherId,
		}))
	) {
		return { status: 'skipped' }
	}
	const savedPackage = await getSavedPackageById(db, {
		userId: orgId,
		packageId,
	})
	const scan = await scanPackageAppForProfile({
		manifest,
		sourceFiles: input.files,
		appPackageId: packageId,
		loadPackage: createSavedPackageClosureLoader({
			env,
			baseUrl: input.baseUrl,
			userId: orgId,
		}),
	})
	const now = new Date().toISOString()
	if (scan.status === 'uncertain' || savedPackage?.isInternetVisible) {
		const { profileId } = await ensurePackageAppProfile({
			db,
			orgId,
			packageId,
			publisherId: input.publisherId,
			now,
		})
		return {
			status: 'needs-approval',
			profileId,
			reasons:
				scan.status === 'uncertain'
					? scan.reasons
					: [
							'The app is visible on the internet, so an owner approves its access.',
						],
		}
	}
	const computed = await computePackageCapabilitySet({
		env,
		ownerUserId: orgId as OwnerId,
		packageId,
		packageKodyId: savedPackage?.kodyId ?? manifest.name,
		sourceId: source.id,
		requestUrl: input.baseUrl,
		publishedCommit: input.publishedCommit,
	})
	const registry = await getStaticRegistry()
	const needs = packageAppProfileNeeds({
		orgId,
		packageId,
		capabilities: scan.capabilities,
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
	const resolved = resolvePackageAppProfileNeeds({ needs, publisherAccess })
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
	const added = await replacePackageAppProfileGrants({
		db,
		orgId,
		profileId,
		publisherId: input.publisherId,
		grants: resolved.grants,
		now,
	})
	for (const grant of added) {
		try {
			await logOrgAuditEvent({
				env,
				orgId,
				action: packageAppProfileGrantAddedAuditAction,
				result: 'success',
				actorUserId: input.publisherId,
				resourceType: 'package',
				resourceId: packageId,
				details: {
					profileId,
					commit: input.publishedCommit,
					grantResourceType: grant.resourceType,
					grantResourceId: grant.resourceId,
					permissions: grant.permissions,
				},
			})
		} catch (error) {
			console.error('package-app-profile-audit-failed', error)
		}
	}
	return { status: 'granted', profileId, added: added.length }
}

export const packageAppProfileGrantAddedAuditAction =
	'package_app.profile_grant.added'
