import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
/**
 * The hidden profile a package app acts as (ADR 0104). Every app acts as one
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
import { McpCallerError } from '#worker/mcp/caller-error.ts'
import { getActiveStableUserRolesAndPermissions } from '#worker/identity/permissions-db.ts'
import {
	type RoleName,
	roleNames,
	userHasRole,
} from '#universal/permissions.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import type { CapabilitySetEntry } from '#worker/package-capabilities/capability-set.ts'
import { isProfilesEnabledFor } from '#worker/profiles/flag.ts'
import {
	isProfileOrgLevelPermission,
	type ProfileGrantResourceType,
	type ProfileRow,
	type RequestedProfileGrant,
} from '#worker/profiles/rules.ts'
import { loadProfileChain, loadProfileGrants } from '#worker/profiles/store.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'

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

/** Each permission of `grants` that `access` does not hold live. */
export function packageAppProfileGrantsMissing(input: {
	orgId: string
	grants: ReadonlyArray<RequestedProfileGrant>
	access: EffectivePermissions
	labelPrefix?: string
}): Array<PackageAppProfileMissing> {
	const missing: Array<PackageAppProfileMissing> = []
	for (const grant of input.grants) {
		const label = `${input.labelPrefix ?? ''}${grant.resourceType} ${grant.resourceId}`
		for (const permission of grant.permissions) {
			const allowed =
				grant.resourceType === 'org'
					? checkOrgWide(input.access, permission).allowed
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
				'Ask an owner of this org to give that access to the publisher, or remove what needs it, then publish again.',
			].join('\n'),
		)
		this.name = 'PackageAppProfileGrantsMissingError'
		this.missing = input.missing
	}
}

/** The publisher's request in the owning org, or null when they cannot act there. */
export const loadPublisherRequest = Effect.fn(
	'package-app-profile.loadPublisherRequest',
)(function* (input: {
	db: D1Database
	orgId: string
	publisherId: string
	username?: string
}) {
	const binding = yield* legacy('loadOrgBindingForOrg', () =>
		loadOrgBindingForOrg(input.db, input.publisherId, input.orgId),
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
})

export const loadPublisherAccess = Effect.fn(
	'package-app-profile.loadPublisherAccess',
)(function* (input: { env: Env; orgId: string; publisherId: string }) {
	const request = yield* loadPublisherRequest({
		db: input.env.APP_DB,
		orgId: input.orgId,
		publisherId: input.publisherId,
	})
	if (!request) return null
	return yield* legacy('computeEffectivePermissions', () =>
		computeEffectivePermissions({ env: input.env, request }),
	)
})

export const isPackageAppProfileEnabled = Effect.fn(
	'package-app-profile.isPackageAppProfileEnabled',
)(function* (input: { db: D1Database; orgId: string; publisherId: string }) {
	return yield* legacy('isProfilesEnabledFor', () =>
		isProfilesEnabledFor(input.db, input.publisherId, input.orgId),
	)
})

const profileInsertColumns = `id, org_id, owner_kind, acting_user_id, parent_profile_id, name,
	depth, expires_at, revoked_at, revoked_by_user_id, created_by_user_id,
	created_by_profile_id, created_at, updated_at, package_app_id`

/**
 * The app's live profile for `publisherId`, created when missing. A profile
 * of an earlier publisher is revoked, so a new publisher never inherits
 * grants someone else's access backed.
 */
export const ensurePackageAppProfile = Effect.fn(
	'package-app-profile.ensurePackageAppProfile',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	publisherId: string
	now: string
}): Effect.fn.Return<{ profileId: string; created: boolean }, unknown> {
	const { db } = input
	const live = yield* d1('package_app_profile.load_live', () =>
		db
			.prepare(
				`SELECT id, acting_user_id, org_id FROM profiles
			 WHERE package_app_id = ? AND revoked_at IS NULL`,
			)
			.bind(input.packageId)
			.first<{ id: string; acting_user_id: string; org_id: string }>(),
	)
	if (
		live &&
		live.acting_user_id === input.publisherId &&
		live.org_id === input.orgId
	) {
		yield* setAuthorityProfile(db, input, live.id)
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
	yield* d1('package_app_profile.ensure_batch', () => db.batch(statements))
	yield* setAuthorityProfile(db, input, profileId)
	return { profileId, created: true }
})

const setAuthorityProfile = Effect.fnUntraced(function* (
	db: D1Database,
	input: { orgId: string; packageId: string; now: string },
	profileId: string,
) {
	yield* d1('package_app_profile.set_authority_profile', () =>
		db
			.prepare(
				`INSERT INTO package_app_authority (package_id, owner_id, profile_id, updated_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(package_id) DO UPDATE SET
				owner_id = excluded.owner_id,
				profile_id = excluded.profile_id,
				updated_at = excluded.updated_at`,
			)
			.bind(input.packageId, input.orgId, profileId, input.now)
			.run(),
	)
})

/**
 * Replace the profile's grants with `grants`. Returns what was added (a
 * permission on a resource the profile did not hold), for the audit.
 */
/**
 * The grants the app's profile needs for `commit`, kept for its capability
 * fingerprint and for an owner approval to apply.
 */
export const recordPackageAppProfileGrantNeeds = Effect.fn(
	'package-app-profile.recordPackageAppProfileGrantNeeds',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
	grants: ReadonlyArray<RequestedProfileGrant>
	siteRole: RoleName | null
}) {
	yield* d1('package_app_profile.record_grant_needs', () =>
		input.db
			.prepare(
				`UPDATE package_app_authority
			 SET profile_grants_commit = ?, profile_grants_json = ?, profile_site_role = ?
			 WHERE package_id = ? AND owner_id = ?`,
			)
			.bind(
				input.commit,
				JSON.stringify(input.grants),
				input.siteRole,
				input.packageId,
				input.orgId,
			)
			.run(),
	)
})

/** The grants recorded for `commit`, or null when none were recorded for it. */
/** The site role recorded for `commit` beside its grant needs, if any. */
export const loadPackageAppProfileSiteRoleNeed = Effect.fn(
	'package-app-profile.loadPackageAppProfileSiteRoleNeed',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
}): Effect.fn.Return<RoleName | null, unknown> {
	const row = yield* d1('package_app_profile.load_site_role_need', () =>
		input.db
			.prepare(
				`SELECT profile_grants_commit, profile_site_role
			 FROM package_app_authority WHERE package_id = ? AND owner_id = ?`,
			)
			.bind(input.packageId, input.orgId)
			.first<{
				profile_grants_commit: string | null
				profile_site_role: string | null
			}>(),
	)
	if (row?.profile_grants_commit !== input.commit) return null
	const role = row.profile_site_role
	return role && roleNames.includes(role as RoleName)
		? (role as RoleName)
		: null
})

/** Whether `personId` holds the site `role` in D1 right now. */
export const holdsSiteRoleLive = Effect.fn(
	'package-app-profile.holdsSiteRoleLive',
)(function* (db: D1Database, personId: string, role: RoleName) {
	const access = yield* legacy('getActiveStableUserRolesAndPermissions', () =>
		getActiveStableUserRolesAndPermissions(db, personId),
	)
	return Boolean(access && userHasRole(access, role))
})

/** Set the app profile's site-role grant; null clears it. */
export const setPackageAppProfileSiteRole = Effect.fn(
	'package-app-profile.setPackageAppProfileSiteRole',
)(function* (input: {
	db: D1Database
	orgId: string
	profileId: string
	siteRole: RoleName | null
	now: string
}) {
	yield* d1('package_app_profile.set_site_role', () =>
		input.db
			.prepare(
				`UPDATE profiles SET site_role = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND package_app_id IS NOT NULL`,
			)
			.bind(input.siteRole, input.now, input.profileId, input.orgId)
			.run(),
	)
})

/** Record that the app profile's grants were just set, settling earlier denials. */
export const markPackageAppProfileGrantsApplied = Effect.fn(
	'package-app-profile.markPackageAppProfileGrantsApplied',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	now: string
}) {
	yield* d1('package_app_profile.mark_grants_applied', () =>
		input.db
			.prepare(
				`UPDATE package_app_authority SET profile_grants_applied_at = ?
			 WHERE package_id = ? AND owner_id = ?`,
			)
			.bind(input.now, input.packageId, input.orgId)
			.run(),
	)
})

export const loadPackageAppProfileGrantNeeds = Effect.fn(
	'package-app-profile.loadPackageAppProfileGrantNeeds',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	commit: string
}): Effect.fn.Return<Array<RequestedProfileGrant> | null, unknown> {
	const row = yield* d1('package_app_profile.load_grant_needs', () =>
		input.db
			.prepare(
				`SELECT profile_grants_commit, profile_grants_json
			 FROM package_app_authority WHERE package_id = ? AND owner_id = ?`,
			)
			.bind(input.packageId, input.orgId)
			.first<{
				profile_grants_commit: string | null
				profile_grants_json: string | null
			}>(),
	)
	if (row?.profile_grants_commit !== input.commit || !row.profile_grants_json) {
		return null
	}
	const grantsJson = row.profile_grants_json
	const parsed = yield* Effect.try({
		try: (): unknown => JSON.parse(grantsJson),
		catch: (error) => error,
	})
	return Array.isArray(parsed) ? (parsed as Array<RequestedProfileGrant>) : null
})

export const replacePackageAppProfileGrants = Effect.fn(
	'package-app-profile.replacePackageAppProfileGrants',
)(function* (input: {
	db: D1Database
	orgId: string
	profileId: string
	publisherId: string
	grants: ReadonlyArray<RequestedProfileGrant>
	now: string
}): Effect.fn.Return<Array<RequestedProfileGrant>, unknown> {
	const { db } = input
	const current =
		(yield* legacy('loadProfileGrants', () =>
			loadProfileGrants(db, {
				orgId: input.orgId,
				profileIds: [input.profileId],
			}),
		)).get(input.profileId) ?? []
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
	yield* d1('package_app_profile.replace_grants_batch', () =>
		db.batch(statements),
	)
	return added
})

export type PackageAppProfileState =
	| { status: 'ready'; profileId: string; chain: Array<string> }
	| { status: 'unavailable' }

/**
 * The live profile an app acts as for `publisherId`: recorded on the app,
 * marked for this package, in the owning org, acting for the publisher, and
 * neither revoked nor expired. Anything else is unavailable, never a person.
 */
export const loadPackageAppProfile = Effect.fn(
	'package-app-profile.loadPackageAppProfile',
)(function* (input: {
	db: D1Database
	orgId: string
	packageId: string
	publisherId: string
	now?: string
}): Effect.fn.Return<PackageAppProfileState, unknown> {
	const row = yield* d1('package_app_profile.load_authority_profile', () =>
		input.db
			.prepare(
				`SELECT profile_id FROM package_app_authority
			 WHERE package_id = ? AND owner_id = ?`,
			)
			.bind(input.packageId, input.orgId)
			.first<{ profile_id: string | null }>(),
	)
	const profileId = row?.profile_id?.trim()
	if (!profileId) return { status: 'unavailable' }
	const chain: Array<ProfileRow> = yield* legacy('loadProfileChain', () =>
		loadProfileChain(input.db, {
			orgId: input.orgId,
			profileId,
		}),
	)
	const self = chain.at(-1)
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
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
})
