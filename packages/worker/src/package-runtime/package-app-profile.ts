/**
 * The hidden profile a package app acts as (ADR 0104). Every app acts as one
 * profile in its owning org, derived from its publisher: the profile's acting
 * person is the publisher, so it never reaches more than the publisher holds
 * live. Nobody picks or sees it. Publish derives grant needs from the version's
 * capabilities and declarations, including folder reads. An uncertain scan
 * falls back to declared capabilities and asks for approval for new access.
 * Grants are not inferred from runtime calls.
 */
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import {
	readStoredOrgPermissions,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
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
import { loadPinnedConnectionPermissions } from '#worker/authorization/pinned-connection-policy.ts'
import { resourceGrantKey } from '#worker/authorization/access-compile.ts'
import { credentialPermissionFamily } from '#worker/credentials/credential-ids.ts'
import { packageAppFolderLabel } from '#universal/capability-review-app-access.ts'
import { listPersonalCredentialCandidates } from '#worker/credentials/personal-credentials.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { getActiveStableUserRolesAndPermissions } from '#worker/identity/permissions-db.ts'
import {
	type RoleName,
	roleNames,
	userHasRole,
} from '#universal/permissions.ts'
import {
	loadLiveOrgBindingForOrg,
	loadOrgBindingForOrg,
} from '#worker/orgs/repo.ts'
import type { CapabilitySetEntry } from '#worker/package-capabilities/capability-set.ts'
import {
	isProfileOrgLevelPermission,
	type ProfileGrantResourceType,
	type ProfileRow,
	type RequestedProfileGrant,
} from '#worker/profiles/rules.ts'
import { loadProfileChain, loadProfileGrants } from '#worker/profiles/store.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import {
	canReadPackageAppFolder,
	type PackageAppReadFolders,
} from './package-app-folders.ts'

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
 * What the version needs: surface permissions from scanned or declared
 * capabilities, credentials and storage reached by its capability set,
 * imported packages, and declared read folders.
 */
export function packageAppProfileNeeds(input: {
	orgId: string
	packageId: string
	capabilities: ReadonlyArray<string>
	surfacePermissionOf: (name: string) => SurfacePermission | null
	capabilityEntries: ReadonlyArray<CapabilitySetEntry>
	importedPackages: ReadonlyArray<{ packageId: string; label: string }>
	readFolders?: PackageAppReadFolders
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
			const baseLabel = `credential "${entry.name ?? entry.credentialId}"`
			const label =
				entry.source === 'need' && entry.needKey
					? `${baseLabel} (needed by "${entry.needKey}")`
					: baseLabel
			needs.push({
				resourceType: 'credential',
				resourceId: entry.credentialId,
				orgId: input.orgId,
				permissions: [credentialPermission(entry.credentialKind)],
				label,
			})
		}
		if (entry.kind === 'storage' && entry.storageId) {
			needs.push({
				resourceType: 'package',
				resourceId: entry.storageId,
				orgId: input.orgId,
				permissions:
					entry.storageAccess === 'read'
						? ['package:read']
						: ['package:read', 'package:write'],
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
	for (const [id, folder] of input.readFolders ?? []) {
		needs.push({
			resourceType: 'file',
			resourceId: id,
			orgId: input.orgId,
			permissions: ['file:read'],
			label: packageAppFolderLabel(id, folder.name),
		})
	}
	return needs
}

export type PackageAppProfileMissing = {
	label: string
	permission: OrgPermission | `${RoleName} site role`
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
	readFolders?: PackageAppReadFolders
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
			const allowed =
				need.resourceType === 'file'
					? permission === 'file:read' &&
						canReadPackageAppFolder(
							input.readFolders,
							input.publisherAccess,
							need.resourceId,
						)
					: checkPermission(input.publisherAccess, permission, resource).allowed
			if (allowed) {
				add(need.resourceType, need.resourceId, permission)
			} else {
				missing.push({
					label:
						need.resourceType === 'file'
							? packageAppFolderLabel(need.resourceId)
							: need.label,
					permission,
				})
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

/** Each permission of `grants` that `access` does not hold live. */
export function packageAppProfileGrantsMissing(input: {
	orgId: string
	grants: ReadonlyArray<RequestedProfileGrant>
	access: EffectivePermissions
	labelPrefix?: string
	readFolders?: PackageAppReadFolders
}): Array<PackageAppProfileMissing> {
	const missing: Array<PackageAppProfileMissing> = []
	for (const grant of input.grants) {
		const resourceLabel =
			grant.resourceType === 'file'
				? packageAppFolderLabel(grant.resourceId)
				: `${grant.resourceType} ${grant.resourceId}`
		const label = `${input.labelPrefix ?? ''}${resourceLabel}`
		for (const permission of grant.permissions) {
			const allowed =
				grant.resourceType === 'org'
					? checkOrgWide(input.access, permission).allowed
					: grant.resourceType === 'file'
						? permission === 'file:read' &&
							canReadPackageAppFolder(
								input.readFolders,
								input.access,
								grant.resourceId,
							)
						: checkPermission(input.access, permission, {
								type: grant.resourceType,
								id: grant.resourceId,
								orgId: input.orgId as OwnerId,
								label,
							} as OrgResource).allowed
			if (!allowed) missing.push({ label, permission })
		}
	}
	return missing
}

export class PackageAppProfileGrantsMissingError extends McpCallerError {
	readonly missing: Array<PackageAppProfileMissing>
	constructor(input: { missing: Array<PackageAppProfileMissing> }) {
		const lines = input.missing.map(
			(item) => `- ${item.permission} for ${item.label}`,
		)
		super(
			[
				'This app version needs access its publisher (you) does not have, so it was not published:',
				...lines,
				'The app runs with a profile limited to the publisher’s access. Ask an org owner to grant the publisher the listed permissions, or remove the dependency on that access, then publish again.',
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
	live?: boolean
}) {
	const loadBinding = input.live
		? loadLiveOrgBindingForOrg
		: loadOrgBindingForOrg
	const binding = await loadBinding(input.db, input.publisherId, input.orgId)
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
	const [effective, personal, pinnedConnectionPermissions] = await Promise.all([
		computeEffectivePermissions({ env: input.env, request }),
		listPersonalCredentialCandidates({
			db: input.env.APP_DB,
			orgId: request.org.id,
			actorPersonId: request.actor?.userId ?? null,
		}),
		loadPinnedConnectionPermissions(input.env.APP_DB, request),
	])
	const access = { ...effective, pinnedConnectionPermissions }
	const personalCredentialUse = new Map<string, OrgPermission>()
	if (personal.length === 0) return { ...access, personalCredentialUse }
	const resourcePermissions = new Map(access.resourcePermissions)
	for (const credential of personal) {
		const key = resourceGrantKey('credential', credential.id)
		const permission: OrgPermission = `${credentialPermissionFamily(credential.kind)}:use`
		personalCredentialUse.set(credential.id, permission)
		resourcePermissions.set(
			key,
			new Set<OrgPermission>([
				...(resourcePermissions.get(key) ?? []),
				permission,
			]),
		)
	}
	return { ...access, resourcePermissions, personalCredentialUse }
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
 * Record the grant and site-role needs for `commit` and clear its prior review.
 */
export async function recordPackageAppProfileGrantNeeds(input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
	grants: ReadonlyArray<RequestedProfileGrant>
	siteRole: RoleName | null
}) {
	// A new commit's needs replace the last one's, and so does its review.
	await input.db
		.prepare(
			`UPDATE package_app_authority
			 SET profile_grants_commit = ?, profile_grants_json = ?, profile_site_role = ?,
				profile_grants_review = NULL, profile_grants_review_reasons_json = NULL
			 WHERE package_id = ? AND owner_id = ?`,
		)
		.bind(
			input.commit,
			JSON.stringify(input.grants),
			input.siteRole,
			input.packageId,
			input.orgId,
		)
		.run()
}

/** The site role recorded for `commit` beside its grant needs, if any. */
export async function loadPackageAppProfileSiteRoleNeed(input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
}): Promise<RoleName | null> {
	const row = await input.db
		.prepare(
			`SELECT profile_grants_commit, profile_site_role
			 FROM package_app_authority WHERE package_id = ? AND owner_id = ?`,
		)
		.bind(input.packageId, input.orgId)
		.first<{
			profile_grants_commit: string | null
			profile_site_role: string | null
		}>()
	if (row?.profile_grants_commit !== input.commit) return null
	const role = row.profile_site_role
	return role && roleNames.includes(role as RoleName)
		? (role as RoleName)
		: null
}

/** Whether `personId` holds the site `role` in D1 right now. */
export async function holdsSiteRoleLive(
	db: D1Database,
	personId: string,
	role: RoleName,
) {
	const access = await getActiveStableUserRolesAndPermissions(db, personId)
	return Boolean(access && userHasRole(access, role))
}

/** Set the app profile's site-role grant; null clears it. */
export async function setPackageAppProfileSiteRole(input: {
	db: D1Database
	orgId: string
	profileId: string
	siteRole: RoleName | null
	now: string
}) {
	await input.db
		.prepare(
			`UPDATE profiles SET site_role = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND package_app_id IS NOT NULL`,
		)
		.bind(input.siteRole, input.now, input.profileId, input.orgId)
		.run()
}

/**
 * Record the apply time and clear the matching commit's review unless
 * `keepReview` is set. If provided, `grantsJson` must also match to clear it.
 */
export async function markPackageAppProfileGrantsApplied(input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
	grantsJson?: string
	/** Grants only part of the recorded needs, so the review keeps waiting. */
	keepReview?: boolean
	now: string
}) {
	const settles = `profile_grants_commit = ?1
		AND (?2 IS NULL OR profile_grants_json = ?2) AND ?6 = 0`
	await input.db
		.prepare(
			`UPDATE package_app_authority SET profile_grants_applied_at = ?3,
				profile_grants_review = CASE WHEN ${settles}
					THEN NULL ELSE profile_grants_review END,
				profile_grants_review_reasons_json = CASE WHEN ${settles}
					THEN NULL ELSE profile_grants_review_reasons_json END
			 WHERE package_id = ?4 AND owner_id = ?5`,
		)
		.bind(
			input.commit,
			input.grantsJson ?? null,
			input.now,
			input.packageId,
			input.orgId,
			input.keepReview ? 1 : 0,
		)
		.run()
}

const packageAppProfileReviewStatuses = ['pending', 'denied'] as const

export type PackageAppProfileReviewStatus =
	(typeof packageAppProfileReviewStatuses)[number]

/**
 * The status and reasons for reviewing a private app version's new access
 * after an uncertain publish scan (ADR 0104).
 */
export type PackageAppProfileReview = {
	packageId: string
	status: PackageAppProfileReviewStatus
	/** The publish whose recorded grants wait. */
	commit: string
	/** Why the scan was uncertain. */
	reasons: Array<string>
}

/** Mark the stored grant needs as pending review. */
export async function requestPackageAppProfileReview(input: {
	db: D1Database
	orgId: string
	packageId: string
	reasons: ReadonlyArray<string>
}) {
	await input.db
		.prepare(
			`UPDATE package_app_authority SET profile_grants_review = 'pending',
				profile_grants_review_reasons_json = ?
			 WHERE package_id = ? AND owner_id = ? AND profile_grants_commit IS NOT NULL`,
		)
		.bind(JSON.stringify(input.reasons), input.packageId, input.orgId)
		.run()
}

/**
 * Mark a pending review for `commit` as denied without changing profile grants.
 * Returns false if there was no matching pending review.
 */
export async function denyPackageAppProfileReview(input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
}) {
	const result = await input.db
		.prepare(
			`UPDATE package_app_authority SET profile_grants_review = 'denied'
			 WHERE package_id = ? AND owner_id = ? AND profile_grants_review = 'pending'
				AND profile_grants_commit = ?`,
		)
		.bind(input.packageId, input.orgId, input.commit)
		.run()
	return (result.meta.changes ?? 0) > 0
}

function readReviewStatus(value: unknown) {
	return (
		packageAppProfileReviewStatuses.find((status) => status === value) ?? null
	)
}

function readReviewReasons(value: string | null) {
	if (!value) return []
	const parsed: unknown = JSON.parse(value)
	return Array.isArray(parsed)
		? parsed.filter((reason): reason is string => typeof reason === 'string')
		: []
}

/**
 * Reviews for these apps of `orgId`, by package id. A review for a commit the
 * package no longer publishes (a failed or unreconciled later publish) is
 * stale and left out.
 */
export async function listPackageAppProfileReviews(input: {
	db: D1Database
	orgId: string
	packageIds: ReadonlyArray<string>
}): Promise<Map<string, PackageAppProfileReview>> {
	const reviews = new Map<string, PackageAppProfileReview>()
	if (input.packageIds.length === 0) return reviews
	const { results } = await input.db
		.prepare(
			`SELECT package_id, profile_grants_commit, profile_grants_review,
				profile_grants_review_reasons_json
			 FROM package_app_authority AS authority
			 WHERE owner_id = ? AND profile_grants_review IS NOT NULL
				AND profile_grants_commit IS NOT NULL
				AND package_id IN (SELECT value FROM json_each(?))
				AND NOT EXISTS (
					SELECT 1 FROM entity_sources AS source
					WHERE source.entity_kind = 'package'
						AND source.entity_id = authority.package_id
						AND source.user_id = authority.owner_id
						AND source.published_commit IS NOT authority.profile_grants_commit${andLiveDeletedAtSql('source')}
				)`,
		)
		.bind(input.orgId, JSON.stringify([...new Set(input.packageIds)]))
		.all<{
			package_id: string
			profile_grants_commit: string
			profile_grants_review: string
			profile_grants_review_reasons_json: string | null
		}>()
	for (const row of results) {
		const status = readReviewStatus(row.profile_grants_review)
		if (!status) continue
		reviews.set(row.package_id, {
			packageId: row.package_id,
			status,
			commit: row.profile_grants_commit,
			reasons: readReviewReasons(row.profile_grants_review_reasons_json),
		})
	}
	return reviews
}

/** The pending or denied review for one app, or null if neither exists. */
export async function loadPackageAppProfileReview(input: {
	db: D1Database
	orgId: string
	packageId: string
}) {
	const reviews = await listPackageAppProfileReviews({
		db: input.db,
		orgId: input.orgId,
		packageIds: [input.packageId],
	})
	return reviews.get(input.packageId) ?? null
}

/**
 * Package ids whose storage grant holds `package:read` without
 * `package:write`: the app version may read those buckets but not write them.
 */
export function readOnlyPackageStorageIdsOf(
	grants: ReadonlyArray<RequestedProfileGrant>,
): Array<string> {
	return grants.flatMap((grant) =>
		grant.resourceType === 'package' &&
		grant.permissions.includes('package:read') &&
		!grant.permissions.includes('package:write')
			? [grant.resourceId]
			: [],
	)
}

/** The grants recorded for `commit`, or null when none were recorded for it. */
export async function loadPackageAppProfileGrantNeeds(input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
}): Promise<Array<RequestedProfileGrant> | null> {
	return (await loadPackageAppProfileGrantNeedsRecord(input))?.grants ?? null
}

/** Like `loadPackageAppProfileGrantNeeds`, with the stored JSON it read. */
export async function loadPackageAppProfileGrantNeedsRecord(input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
}): Promise<{ grants: Array<RequestedProfileGrant>; json: string } | null> {
	const row = await input.db
		.prepare(
			`SELECT profile_grants_commit, profile_grants_json
			 FROM package_app_authority WHERE package_id = ? AND owner_id = ?`,
		)
		.bind(input.packageId, input.orgId)
		.first<{
			profile_grants_commit: string | null
			profile_grants_json: string | null
		}>()
	if (row?.profile_grants_commit !== input.commit || !row.profile_grants_json) {
		return null
	}
	const parsed: unknown = JSON.parse(row.profile_grants_json)
	return Array.isArray(parsed)
		? {
				grants: (parsed as Array<RequestedProfileGrant>).map((grant) => ({
					...grant,
					permissions: readStoredOrgPermissions(grant.permissions),
				})),
				json: row.profile_grants_json,
			}
		: null
}

/** The part of `grants` the app profile does not hold yet. */
export async function packageAppProfileGrantsNotHeld(input: {
	db: D1Database
	orgId: string
	profileId: string
	grants: ReadonlyArray<RequestedProfileGrant>
}): Promise<Array<RequestedProfileGrant>> {
	const current =
		(
			await loadProfileGrants(input.db, {
				orgId: input.orgId,
				profileIds: [input.profileId],
			})
		).get(input.profileId) ?? []
	return addedProfilePermissions(input.grants, current)
}

function addedProfilePermissions(
	grants: ReadonlyArray<RequestedProfileGrant>,
	current: Iterable<{
		resourceType: string
		resourceId: string
		permissions: Iterable<string>
	}>,
) {
	const held = new Map<string, Set<string>>()
	for (const grant of current) {
		const key = `${grant.resourceType}:${grant.resourceId}`
		let set = held.get(key)
		if (!set) held.set(key, (set = new Set()))
		for (const permission of grant.permissions) set.add(permission)
	}
	const added: Array<RequestedProfileGrant> = []
	for (const grant of grants) {
		const have = held.get(`${grant.resourceType}:${grant.resourceId}`)
		const fresh = grant.permissions.filter(
			(permission) => !have?.has(permission),
		)
		if (fresh.length > 0) added.push({ ...grant, permissions: fresh })
	}
	return added
}

/** The site role the app profile holds now, if any. */
export async function loadPackageAppProfileSiteRole(input: {
	db: D1Database
	orgId: string
	profileId: string
}): Promise<string | null> {
	const row = await input.db
		.prepare(
			`SELECT site_role FROM profiles
			 WHERE id = ? AND org_id = ? AND package_app_id IS NOT NULL`,
		)
		.bind(input.profileId, input.orgId)
		.first<{ site_role: string | null }>()
	return row?.site_role ?? null
}

const appProfileGrantScope =
	"org_id = ? AND subject_type = 'profile' AND subject_id = ?"

export async function removeUndeclaredPackageAppFolderGrants(input: {
	db: D1Database
	orgId: string
	profileId: string
	readFolders: PackageAppReadFolders
	now: string
}) {
	const ids = [...input.readFolders.keys()]
	await input.db
		.prepare(
			`UPDATE grants SET deleted_at = ?, updated_at = ?
			 WHERE ${appProfileGrantScope} AND resource_type = 'file' AND deleted_at IS NULL
			 AND resource_id NOT IN (SELECT value FROM json_each(?))`,
		)
		.bind(
			input.now,
			input.now,
			input.orgId,
			input.profileId,
			JSON.stringify(ids),
		)
		.run()
}

async function loadAppProfileGrantRows(input: {
	db: D1Database
	orgId: string
	profileId: string
}) {
	const { results } = await input.db
		.prepare(
			`SELECT g.id, g.resource_type, g.resource_id, g.expires_at, g.preset,
				g.created_by_user_id, g.origin, g.allow_unmappable_credential_changes, gp.permission
			 FROM grants g LEFT JOIN grant_permissions gp ON gp.grant_id = g.id
			 WHERE ${appProfileGrantScope} AND g.deleted_at IS NULL`,
		)
		.bind(input.orgId, input.profileId)
		.all<{
			id: string
			resource_type: string
			resource_id: string
			expires_at: string | null
			preset: string | null
			created_by_user_id: string
			origin: string
			allow_unmappable_credential_changes: number
			permission: string | null
		}>()
	const grants = new Map<
		string,
		{
			id: string
			resourceType: string
			resourceId: string
			expiresAt: string | null
			preset: string | null
			createdByUserId: string
			origin: string
			allowUnmappableCredentialChanges: number
			permissions: Set<string>
		}
	>()
	for (const row of results) {
		let grant = grants.get(row.id)
		if (!grant) {
			grant = {
				id: row.id,
				resourceType: row.resource_type,
				resourceId: row.resource_id,
				expiresAt: row.expires_at,
				preset: row.preset,
				createdByUserId: row.created_by_user_id,
				origin: row.origin,
				allowUnmappableCredentialChanges:
					row.allow_unmappable_credential_changes,
				permissions: new Set(),
			}
			grants.set(row.id, grant)
		}
		if (row.permission !== null) grant.permissions.add(row.permission)
	}
	return [...grants.values()]
}

type ReplacePackageAppProfileGrantsInput = {
	db: D1Database
	orgId: string
	profileId: string
	publisherId: string
	grants: ReadonlyArray<RequestedProfileGrant>
	now: string
}

type PackageAppProfileApprovalState = {
	packageId: string
	commit: string
	grantsJson: string
	siteRole: RoleName | null
	keepReview: boolean
}

/**
 * Replace the profile's grants and return the permissions added for audit.
 * With an approval, return null if the reviewed state no longer matches.
 */
export function replacePackageAppProfileGrants(
	input: ReplacePackageAppProfileGrantsInput,
): Promise<Array<RequestedProfileGrant>>
export function replacePackageAppProfileGrants(
	input: ReplacePackageAppProfileGrantsInput,
	approval: PackageAppProfileApprovalState,
): Promise<Array<RequestedProfileGrant> | null>
export async function replacePackageAppProfileGrants(
	input: ReplacePackageAppProfileGrantsInput,
	approval?: PackageAppProfileApprovalState,
): Promise<Array<RequestedProfileGrant> | null> {
	const { db } = input
	const current = await loadAppProfileGrantRows(input)
	const retained = new Set<string>()
	const currentByResource = new Map<string, typeof current>()
	for (const grant of current) {
		const key = `${grant.resourceType}:${grant.resourceId}`
		let rows = currentByResource.get(key)
		if (!rows) currentByResource.set(key, (rows = []))
		rows.push(grant)
	}
	for (const grant of input.grants) {
		const keep = currentByResource
			.get(resourceGrantKey(grant.resourceType, grant.resourceId))
			?.find(
				(row) =>
					!retained.has(row.id) &&
					row.expiresAt === null &&
					row.preset === null &&
					row.createdByUserId === input.publisherId &&
					row.origin === 'manual' &&
					row.allowUnmappableCredentialChanges === 0 &&
					row.permissions.size === grant.permissions.length &&
					grant.permissions.every((permission) =>
						row.permissions.has(permission),
					),
			)
		if (keep) retained.add(keep.id)
		else break
	}
	const unchanged =
		retained.size === current.length && retained.size === input.grants.length
	if (unchanged && !approval) return []
	const added = unchanged
		? []
		: addedProfilePermissions(
				input.grants,
				current
					.filter((row) => row.expiresAt === null || row.expiresAt > input.now)
					.map((row) => ({
						...row,
						permissions: readStoredOrgPermissions([...row.permissions]),
					})),
			)
	const reviewedState = `package_id = ? AND owner_id = ? AND profile_id = ?
		AND profile_grants_commit = ? AND profile_grants_json = ? AND profile_site_role IS ?`
	const reviewedBindings = approval
		? [
				approval.packageId,
				input.orgId,
				input.profileId,
				approval.commit,
				approval.grantsJson,
				approval.siteRole,
			]
		: []
	const matchesReview = approval
		? `EXISTS (SELECT 1 FROM package_app_authority WHERE ${reviewedState})`
		: ''
	const andMatchesReview = matchesReview ? `AND ${matchesReview}` : ''
	const whereMatchesReview = matchesReview ? `WHERE ${matchesReview}` : ''
	const statements: Array<D1PreparedStatement> = []
	if (!unchanged)
		statements.push(
			db
				.prepare(
					`UPDATE grants SET deleted_at = ?, updated_at = ?
				 WHERE ${appProfileGrantScope} AND deleted_at IS NULL ${andMatchesReview}`,
				)
				.bind(
					input.now,
					input.now,
					input.orgId,
					input.profileId,
					...reviewedBindings,
				),
		)
	const insertions = (unchanged ? [] : input.grants).map((grant) => ({
		...grant,
		id: `grant_${crypto.randomUUID()}`,
	}))
	for (const batch of chunkArray(
		insertions,
		Math.floor((maxD1BoundParameters - reviewedBindings.length) / 8),
	)) {
		const values = batch
			.map(() => "(?, ?, ?, ?, 'profile', ?, NULL, ?, ?, ?, 'manual', NULL)")
			.join(', ')
		statements.push(
			db
				.prepare(
					`INSERT INTO grants (
					id, org_id, resource_type, resource_id, subject_type, subject_id,
					preset, created_by_user_id, created_at, updated_at, origin, expires_at
				) SELECT * FROM (VALUES ${values}) ${whereMatchesReview}`,
				)
				.bind(
					...batch.flatMap((grant) => [
						grant.id,
						input.orgId,
						grant.resourceType,
						grant.resourceId,
						input.profileId,
						input.publisherId,
						input.now,
						input.now,
					]),
					...reviewedBindings,
				),
		)
	}
	const permissions = insertions.flatMap((grant) =>
		grant.permissions.map((permission) => [grant.id, permission]),
	)
	for (const batch of chunkArray(
		permissions,
		Math.floor((maxD1BoundParameters - reviewedBindings.length) / 2),
	)) {
		statements.push(
			db
				.prepare(
					`INSERT INTO grant_permissions (grant_id, permission)
				 SELECT * FROM (VALUES ${batch.map(() => '(?, ?)').join(', ')}) ${whereMatchesReview}`,
				)
				.bind(...batch.flat(), ...reviewedBindings),
		)
	}
	if (approval) {
		statements.push(
			db
				.prepare(
					`UPDATE profiles SET site_role = ?, updated_at = ?
				 WHERE id = ? AND org_id = ? AND package_app_id IS NOT NULL ${andMatchesReview}`,
				)
				.bind(
					approval.siteRole,
					input.now,
					input.profileId,
					input.orgId,
					...reviewedBindings,
				),
			db
				.prepare(
					`UPDATE package_app_authority SET profile_grants_applied_at = ?
				 ${approval.keepReview ? '' : ', profile_grants_review = NULL, profile_grants_review_reasons_json = NULL'}
				 WHERE ${reviewedState}`,
				)
				.bind(input.now, ...reviewedBindings),
		)
	}
	const results = await db.batch(statements)
	if (approval && !results.at(-1)?.meta.changes) return null
	return added
}

export type PackageAppProfileState =
	| { status: 'ready'; profileId: string; chain: Array<string> }
	| { status: 'unavailable' }

export type PrefetchedPackageAppProfile = {
	profileId: string | null
	profile: Pick<
		ProfileRow,
		| 'id'
		| 'parent_profile_id'
		| 'package_app_id'
		| 'acting_user_id'
		| 'revoked_at'
		| 'expires_at'
	> | null
	/** Answers a nested profile's chain from a bulk read. Defaults to its own read. */
	loadChain?: (profileId: string) => Promise<Array<ProfileRow>>
}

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
	prefetched?: PrefetchedPackageAppProfile
}): Promise<PackageAppProfileState> {
	const now = input.now ?? new Date().toISOString()
	const isValidRootProfile = (
		profileId: string,
		self: Pick<
			ProfileRow,
			'id' | 'package_app_id' | 'acting_user_id' | 'revoked_at' | 'expires_at'
		>,
	) =>
		self.id === profileId &&
		self.package_app_id === input.packageId &&
		self.acting_user_id === input.publisherId &&
		!self.revoked_at &&
		!(self.expires_at && self.expires_at <= now)
	if (input.prefetched !== undefined) {
		const profileId = input.prefetched.profileId?.trim()
		if (!profileId) return { status: 'unavailable' }
		const self = input.prefetched.profile
		if (!self) return { status: 'unavailable' }
		if (self.parent_profile_id == null) {
			return isValidRootProfile(profileId, self)
				? { status: 'ready', profileId, chain: [profileId] }
				: { status: 'unavailable' }
		}
		const chain: Array<ProfileRow> = input.prefetched.loadChain
			? await input.prefetched.loadChain(profileId)
			: await loadProfileChain(input.db, { orgId: input.orgId, profileId })
		const leaf = chain.at(-1)
		if (chain.length !== 1 || !leaf || !isValidRootProfile(profileId, leaf)) {
			return { status: 'unavailable' }
		}
		return { status: 'ready', profileId, chain: [profileId] }
	}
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
	if (chain.length !== 1 || !self || !isValidRootProfile(profileId, self)) {
		return { status: 'unavailable' }
	}
	return { status: 'ready', profileId, chain: [profileId] }
}
