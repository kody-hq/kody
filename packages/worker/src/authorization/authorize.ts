import { AsyncLocalStorage } from 'node:async_hooks'
import {
	isGrantablePermission,
	isOrgWideManagePermission,
	isOrgWideReadPermission,
} from '@kody-internal/shared/grant-presets.ts'
import {
	isOrgGrantResourceType,
	isResourceCreationPermission,
	orgPermissions,
	type OrgGrantResourceType,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { AuthorizationUnavailableError } from './authorization-unavailable.ts'
import { retryAuthorizationRead } from './d1-read-retry.ts'
import {
	compiledAccessExpired,
	compileAccessForRequest,
	forgetCompiledAccess,
	resourceGrantKey,
	type CompiledAccess,
} from './access-compile.ts'
import {
	chainExpiry,
	isProfileOrgLevelPermission,
	maxProfileDepth,
} from '#worker/profiles/rules.ts'
import {
	loadProfileChain,
	loadProfileGrants as loadProfileSnapshotGrants,
} from '#worker/profiles/store.ts'
import { memberCreationKindFor } from './member-creation-permissions.ts'
import {
	loadPinnedConnectionPermissions,
	pinnedConnectionExplicitPermissions,
	type PinnedConnectionPermissions,
} from './pinned-connection-policy.ts'
import {
	describeUnmappableCredentials,
	isUnmappableCredentialLockedPermission,
	listLiveOrgPackageIds,
	loadPackageUnmappableCredentials,
	unmappableCredentialAllowHint,
	unmappableCredentialLockedPermissions,
	type UnmappableCredential,
} from '#worker/credentials/package-unmappable-credentials.ts'

/** A concrete org resource a permission is checked on. */
export type OrgResource = {
	type: OrgGrantResourceType
	id: string
	orgId: OwnerId
	/**
	 * Human-readable name for denial messages (package name, credential name,
	 * inbox address), shown only to callers who may see the resource.
	 */
	label?: string
}

/**
 * What one request may do in its org: the compiled role and grant
 * permissions, then what its credential narrows that to.
 */
export type EffectivePermissions = {
	pinnedConnectionPermissions?: PinnedConnectionPermissions
	orgId: OwnerId
	/** Org-level permissions (role basics + grants on the org resource). */
	permissions: ReadonlySet<OrgPermission>
	/** True when the actor is an Owner. */
	isOwner: boolean
	/** True when the actor is an Admin (see {@link hasOwnerAuthority}). */
	isAdmin?: boolean
	/** Per-resource grants keyed by `${type}:${id}`. */
	resourcePermissions: ReadonlyMap<string, ReadonlySet<OrgPermission>>
	credentialScopes: ReadonlySet<OrgPermission> | null
	/**
	 * ADR 0092: the profile chain when the credential acts as a profile, else
	 * absent. Every check intersects each layer.
	 */
	profileChain?: ProfileChainAccess | null
	/** Earliest grant expiry the compile used; stale from then on. */
	validUntil?: string | null
	/**
	 * Packages (keyed `package:${id}`) where a non-Owner's write or publish
	 * grant is locked by unmappable credentials. Absent means none.
	 */
	unmappableCredentialLocks?: ReadonlyMap<
		string,
		ReadonlyArray<UnmappableCredential>
	> | null
}

export type ProfileChainLayer = {
	id: string
	name: string
	/** True for the profile the credential acts as; false for an ancestor. */
	self: boolean
	/** Set on the hidden profile a package app acts as (ADR 0104). */
	packageAppId?: string | null
	/** Org-level allowlist permissions granted on the org resource. */
	orgPermissions: ReadonlySet<OrgPermission>
	/** Snapshot grants keyed by `${type}:${id}`. */
	resourcePermissions: ReadonlyMap<string, ReadonlySet<OrgPermission>>
}

export type ProfileChainAccess = {
	/** Set when the profile or an ancestor is revoked or expired. */
	inactive: {
		id: string
		name: string
		self: boolean
		reason: 'revoked' | 'expired'
	} | null
	/** The acting profile first, then its ancestors nearest first. */
	layers: ReadonlyArray<ProfileChainLayer>
}

export type AuthorizationDenialCode =
	| 'unauthenticated'
	| 'wrong_org'
	| 'missing_permission'
	| 'credential_scope'
	| 'profile_inactive'
	| 'profile_grant'
	| 'unmappable_credentials'

/**
 * A request lacks a permission. Callers can clear it (sign in, use another
 * credential, ask for a grant), so it is an `McpCallerError`.
 */
export class AuthorizationError extends McpCallerError {
	readonly code: AuthorizationDenialCode
	readonly permission: OrgPermission
	readonly orgId: OwnerId | null
	readonly resource: OrgResource | null
	/**
	 * For `credential_scope`: the credential's scopes plus the missing one, so
	 * callers can mint a replacement token without guessing the full list.
	 */
	readonly mintScopes: ReadonlyArray<OrgPermission> | null

	constructor(input: {
		code: AuthorizationDenialCode
		permission: OrgPermission
		orgId: OwnerId | null
		resource: OrgResource | null
		message: string
		mintScopes?: ReadonlyArray<OrgPermission> | null
	}) {
		super(input.message)
		this.name = 'AuthorizationError'
		this.code = input.code
		this.permission = input.permission
		this.orgId = input.orgId
		this.resource = input.resource
		this.mintScopes = input.mintScopes ?? null
	}
}

export type AuthorizationDecision =
	| { allowed: true }
	| { allowed: false; error: AuthorizationError }

/**
 * ADR 0092: one recursive chain query plus one grant read, only for a
 * profile-bound credential; unprofiled requests pay nothing. A chain that does
 * not belong to the actor fails closed as revoked.
 */
async function loadProfileChainAccess(
	env: Env,
	request: RequestContext,
): Promise<{ chain: ProfileChainAccess; validUntil: string | null } | null> {
	const profileId = request.credential.profileId
	if (!profileId) return null
	// The chain is read in the profile's own org; its grants below are read in
	// the request's org, so a visit to an app shared from another org counts
	// only the grants written against that app's org.
	const readGrants = (profileIds: ReadonlyArray<string>) =>
		retryAuthorizationRead(() =>
			loadProfileSnapshotGrants(env.APP_DB, {
				orgId: request.org.id,
				profileIds,
			}),
		)
	// Authentication already walked this chain. Use the IDs only to start
	// the two primary reads together. Long-lived readers must still check
	// the live chain on every delivery, including revocation and expiry.
	const hint = request.credential.profileChain
	const [rows, prefetched] = await Promise.all([
		retryAuthorizationRead(() =>
			loadProfileChain(env.APP_DB, {
				orgId: request.credential.profileOrgId ?? request.org.id,
				profileId,
			}),
		),
		hint && hint.length <= maxProfileDepth + 1 && hint.at(-1) === profileId
			? readGrants(hint)
			: null,
	])
	const tip = rows.at(-1)
	if (
		!tip ||
		tip.id !== profileId ||
		rows.some((row) => row.acting_user_id !== request.actor?.userId)
	) {
		return {
			chain: {
				inactive: {
					id: profileId,
					name: tip?.name ?? profileId,
					self: true,
					reason: 'revoked',
				},
				layers: [],
			},
			validUntil: null,
		}
	}
	const now = new Date().toISOString()
	const nearestFirst = [...rows].reverse()
	const inactiveRow = nearestFirst.find(
		(row) =>
			row.revoked_at !== null ||
			(row.expires_at !== null && row.expires_at <= now),
	)
	const grants =
		prefetched &&
		hint?.length === rows.length &&
		rows.every((row, index) => row.id === hint[index])
			? prefetched
			: await readGrants(rows.map((row) => row.id))
	const layers = nearestFirst.map((row): ProfileChainLayer => {
		const orgLevel = new Set<OrgPermission>()
		const byResource = new Map<string, Set<OrgPermission>>()
		for (const grant of grants.get(row.id) ?? []) {
			if (grant.resourceType === 'org') {
				for (const permission of grant.permissions) orgLevel.add(permission)
				continue
			}
			const key = resourceGrantKey(
				grant.resourceType as OrgGrantResourceType,
				grant.resourceId,
			)
			const held = byResource.get(key) ?? new Set<OrgPermission>()
			for (const permission of grant.permissions) held.add(permission)
			byResource.set(key, held)
		}
		return {
			id: row.id,
			name: row.name,
			self: row.id === profileId,
			packageAppId: row.package_app_id ?? null,
			orgPermissions: orgLevel,
			resourcePermissions: byResource,
		}
	})
	return {
		chain: {
			inactive: inactiveRow
				? {
						id: inactiveRow.id,
						name: inactiveRow.name,
						self: inactiveRow.id === profileId,
						reason: inactiveRow.revoked_at ? 'revoked' : 'expired',
					}
				: null,
			layers,
		},
		validUntil: chainExpiry(rows),
	}
}

function earliest(a: string | null | undefined, b: string | null | undefined) {
	if (!a) return b ?? null
	if (!b) return a
	return a < b ? a : b
}

/**
 * Owner-level authority: an Owner, or an Admin. Admins pass the gates written
 * for Owners except the ones about Owners themselves (changing, removing, or
 * promoting to Owner) and deleting the org, which they lack `org:delete` for.
 */
export function hasOwnerAuthority(access: {
	isOwner: boolean
	isAdmin?: boolean
}): boolean {
	return access.isOwner || access.isAdmin === true
}

function toEffective(
	compiled: CompiledAccess,
	request: RequestContext,
	profile: {
		chain: ProfileChainAccess
		validUntil: string | null
	} | null = null,
	unmappableCredentialLocks: EffectivePermissions['unmappableCredentialLocks'] = null,
): EffectivePermissions {
	return {
		...(profile ? { profileChain: profile.chain } : {}),
		...(unmappableCredentialLocks?.size ? { unmappableCredentialLocks } : {}),
		orgId: compiled.orgId,
		permissions: compiled.orgPermissions,
		isOwner: compiled.isOwner,
		...(compiled.isAdmin ? { isAdmin: true } : {}),
		resourcePermissions: compiled.resourcePermissions,
		credentialScopes: request.credential.scopes
			? new Set(request.credential.scopes)
			: null,
		validUntil: profile
			? earliest(compiled.validUntil, profile.validUntil)
			: compiled.validUntil,
	}
}

/**
 * Unmappable-credential locks on the packages a non-Owner may write or
 * publish by grant, read live so a credential that becomes unmappable locks
 * existing collaborators at once. Grants that allow changes are skipped. An
 * org-wide `package:write` or `package:publish` grant reaches every live
 * package in the org, so every one of them is checked.
 */
async function loadUnmappableCredentialLocks(
	env: Env,
	compiled: CompiledAccess,
	request: RequestContext,
): Promise<Map<string, ReadonlyArray<UnmappableCredential>> | null> {
	if (hasOwnerAuthority(compiled)) return null
	const packageIds = new Set<string>()
	for (const [key, granted] of compiled.resourcePermissions) {
		if (!key.startsWith('package:')) continue
		if (
			!unmappableCredentialLockedPermissions.some((permission) =>
				granted.has(permission),
			)
		) {
			continue
		}
		packageIds.add(key.slice('package:'.length))
	}
	if (
		unmappableCredentialLockedPermissions.some((permission) =>
			compiled.orgPermissions.has(permission),
		)
	) {
		const ids = await retryAuthorizationRead(() =>
			listLiveOrgPackageIds(env.APP_DB, compiled.orgId),
		)
		for (const id of ids) {
			packageIds.add(id)
		}
	}
	for (const id of packageIds) {
		if (
			compiled.unmappableChangesAllowed?.has(resourceGrantKey('package', id))
		) {
			packageIds.delete(id)
		}
	}
	if (packageIds.size === 0) return null
	const locks = await loadPackageUnmappableCredentials({
		env,
		orgId: compiled.orgId,
		packageIds: [...packageIds],
		request,
	})
	return new Map(
		[...locks].map(([id, credentials]) => [
			resourceGrantKey('package', id),
			credentials,
		]),
	)
}

function unmappableCredentialLock(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource: OrgResource | undefined,
) {
	if (hasOwnerAuthority(access) || resource?.type !== 'package') return null
	if (!isUnmappableCredentialLockedPermission(permission)) return null
	return (
		access.unmappableCredentialLocks?.get(
			resourceGrantKey('package', resource.id),
		) ?? null
	)
}

function unmappableCredentialDenialMessage(
	access: EffectivePermissions | null,
	permission: OrgPermission,
	resource: OrgResource | undefined,
	credentials: ReadonlyArray<UnmappableCredential>,
) {
	const target = resource
		? describeResource(access, resource, permission)
		: 'This package'
	return `Blocked: ${permission} on ${target} is owner-only while it has unmappable credentials: ${describeUnmappableCredentials(credentials)}. They always act as the owning org, so anyone who can change or publish the package's code could make it use them. ${unmappableCredentialAllowHint}`
}

const effectivePermissionsByRequest = new WeakMap<
	RequestContext,
	Promise<EffectivePermissions>
>()

/** After a grant write, recompute person and profile access on the next check. */
export function invalidateRequestPermissions(request: RequestContext) {
	effectivePermissionsByRequest.delete(request)
	forgetCompiledAccess(request)
}

/**
 * Compile what `request` may do in its org. Cached per request context, so a
 * request that checks many permissions loads its grants once, until a grant
 * the compile used expires.
 */
export function computeEffectivePermissions(input: {
	env: Env
	request: RequestContext
}): Promise<EffectivePermissions> {
	const cached = effectivePermissionsByRequest.get(input.request)
	if (!cached) return loadEffectivePermissions(input)
	return cached.then((effective) =>
		compiledAccessExpired({ validUntil: effective.validUntil ?? null })
			? loadEffectivePermissions(input)
			: effective,
	)
}

function loadEffectivePermissions(input: {
	env: Env
	request: RequestContext
}): Promise<EffectivePermissions> {
	const promise = (async () => {
		const compiled = await compileAccessForRequest({
			db: input.env.APP_DB,
			request: input.request,
		})
		const [profile, locks] = await Promise.all([
			input.request.credential.profileId
				? runOnD1Primary(() => loadProfileChainAccess(input.env, input.request))
				: null,
			loadUnmappableCredentialLocks(input.env, compiled, input.request),
		])
		const effective = toEffective(compiled, input.request, profile, locks)
		return effective
	})().catch((error: unknown) => {
		if (effectivePermissionsByRequest.get(input.request) === promise) {
			effectivePermissionsByRequest.delete(input.request)
		}
		// Preserve caller errors; report other failures to load effective
		// permissions as unavailable, not as a denial.
		if (error instanceof McpCallerError) throw error
		throw new AuthorizationUnavailableError({ cause: error })
	})
	effectivePermissionsByRequest.set(input.request, promise)
	return promise
}

function describeResource(
	access: EffectivePermissions | null,
	resource: OrgResource,
	permission: OrgPermission,
) {
	// A credential is keyed by id, but people name it by family and name.
	const noun =
		resource.type === 'credential'
			? (permission.split(':')[0] ?? 'credential')
			: resource.type.replaceAll('_', ' ')
	if (access && canNameResource(access, resource, permission)) {
		return `${noun} ${resource.label ?? `"${resource.id}"`}`
	}
	if (resource.label || !resource.id) {
		return `this ${resource.type === 'email' ? 'inbox' : noun}`
	}
	return `${noun} "${resource.id}"`
}

function capitalize(text: string) {
	return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * Chat denials name the room with effective Read or Manage access. Other
 * resources use Owner authority or a non-create permission in the resource's
 * permission family (the denied permission's family for credentials).
 */
function canNameResource(
	access: EffectivePermissions,
	resource: OrgResource,
	deniedPermission: OrgPermission,
) {
	if (resource.orgId !== access.orgId) return false
	// Room metadata follows the same read/sharing check as the grant list,
	// including the acting profile and credential on an Owner's request.
	if (resource.type === 'chat') {
		return (
			allowsPermission(access, 'chat:read', resource) ||
			allowsPermission(access, 'chat:manage_access', resource)
		)
	}
	if (hasOwnerAuthority(access)) return true
	const family =
		resource.type === 'credential'
			? deniedPermission.split(':')[0]
			: resource.type
	return orgPermissions.some((permission) => {
		const [permissionFamily] = permission.split(':')
		return (
			permissionFamily === family &&
			!isResourceCreationPermission(permission) &&
			holdsPermission(access, permission, resource)
		)
	})
}

function holdsPermission(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource: OrgResource | undefined,
) {
	if (
		resource?.type === 'credential' &&
		pinnedConnectionExplicitPermissions.has(permission)
	) {
		const explicit = access.pinnedConnectionPermissions?.get(resource.id)
		if (explicit) return explicit.has(permission)
	}
	if (access.isOwner) return true
	if (access.permissions.has(permission)) return true
	if (resource) {
		const granted = access.resourcePermissions.get(
			resourceGrantKey(resource.type, resource.id),
		)
		return granted?.has(permission) ?? false
	}
	// Surface / discovery checks (§6.3): the permission is held somewhere in
	// the org when any resource grant includes it.
	for (const granted of access.resourcePermissions.values()) {
		if (granted.has(permission)) return true
	}
	return false
}

function deny(input: {
	code: AuthorizationDenialCode
	permission: OrgPermission
	access: EffectivePermissions
	resource: OrgResource | undefined
	message: string
}): AuthorizationDecision {
	return {
		allowed: false,
		error: new AuthorizationError({
			code: input.code,
			permission: input.permission,
			orgId: input.access.orgId,
			resource: input.resource ?? null,
			message: input.message,
			mintScopes:
				input.code === 'credential_scope'
					? credentialMintScopes(input.access, input.permission)
					: null,
		}),
	}
}

/** The credential's scopes plus `permission`, sorted for a stable command. */
function credentialMintScopes(
	access: EffectivePermissions,
	permission: OrgPermission,
): Array<OrgPermission> {
	return [...new Set([...(access.credentialScopes ?? []), permission])].sort()
}

function denialCode(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource: OrgResource | undefined,
): AuthorizationDenialCode | null {
	if (resource && resource.orgId !== access.orgId) return 'wrong_org'
	if (!holdsPermission(access, permission, resource)) {
		return 'missing_permission'
	}
	const blocked = profileChainBlock(access, permission, resource)
	if (blocked) return blocked.code
	if (unmappableCredentialLock(access, permission, resource)) {
		return 'unmappable_credentials'
	}
	if (access.credentialScopes && !access.credentialScopes.has(permission)) {
		return 'credential_scope'
	}
	return null
}

function profileLayerHolds(
	layer: ProfileChainLayer,
	permission: OrgPermission,
	resource: OrgResource | undefined,
) {
	if (layer.orgPermissions.has(permission)) return true
	if (resource) {
		return (
			layer.resourcePermissions
				.get(resourceGrantKey(resource.type, resource.id))
				?.has(permission) ?? false
		)
	}
	for (const granted of layer.resourcePermissions.values()) {
		if (granted.has(permission)) return true
	}
	return false
}

function profileGrantResourceTypeFor(
	permission: OrgPermission,
): OrgGrantResourceType | 'org' | null {
	if (isProfileOrgLevelPermission(permission)) return 'org'
	const separator = permission.indexOf(':')
	if (separator <= 0) return null
	const family = permission.slice(0, separator)
	if (family === 'secret' || family === 'integration') {
		return isGrantablePermission(family, permission) ? 'credential' : null
	}
	if (
		isOrgGrantResourceType(family) &&
		family !== 'credential' &&
		isGrantablePermission(family, permission)
	) {
		return family
	}
	return null
}

/** The first profile layer that blocks `permission`, self before ancestors. */
function profileChainBlock(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource: OrgResource | undefined,
): {
	code: 'profile_inactive' | 'profile_grant'
	layer: {
		id: string
		name: string
		self: boolean
		packageAppId?: string | null
		reason?: 'revoked' | 'expired'
	}
} | null {
	const chain = access.profileChain
	if (!chain) return null
	if (chain.inactive) return { code: 'profile_inactive', layer: chain.inactive }
	if (chain.layers.length === 0) {
		return {
			code: 'profile_inactive',
			layer: { id: '', name: 'unknown', self: true, reason: 'revoked' },
		}
	}
	for (const layer of chain.layers) {
		if (!profileLayerHolds(layer, permission, resource)) {
			return { code: 'profile_grant', layer }
		}
	}
	return null
}

/**
 * Only the profile layers: true when the request acts as no profile or every
 * layer of its chain holds `permission` on `resource`. For a permission no
 * role holds (`secret:read_local`), where `checkPermission` cannot apply.
 */
export function profileChainAllows(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource: OrgResource,
) {
	return profileChainBlock(access, permission, resource) === null
}

function profileDenialMessage(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource: OrgResource | undefined,
	options?: { orgWide?: boolean },
) {
	const blocked = profileChainBlock(access, permission, resource)
	if (!blocked) return null
	const target = resource
		? ` on ${describeProfileTarget(access, resource, permission)}`
		: ''
	const { layer } = blocked
	if (blocked.code === 'profile_inactive') {
		return layer.self
			? `Profile "${layer.name}" is ${layer.reason ?? 'revoked'}, so it cannot use ${permission}${target}.`
			: `Parent profile "${layer.name}" is ${layer.reason ?? 'revoked'}, so the profiles below it cannot use ${permission}${target}.`
	}
	let message: string
	if (!layer.self) {
		message = `Parent profile "${layer.name}" does not hold ${permission}${target}, so the profiles below it cannot use it.`
	} else if (layer.packageAppId) {
		const idNote = layer.id ? ` (${layer.id})` : ''
		const appHint =
			!resource && !isProfileOrgLevelPermission(permission)
				? `Published app profiles receive grants only when the app is published, and profiles cannot hold org-wide ${permission}.`
				: resource?.type === 'file' && permission === 'file:read'
					? "New package app folder access must be declared in the app's manifest and approved by an org Owner."
					: 'Published app profiles receive grants only when the app is published (or approved by an org Owner for internet-visible or uncertain publishes).'
		message = `Package app profile "${layer.name}"${idNote} was not granted ${permission}${target}. ${appHint}`
	} else if (options?.orgWide && !isProfileOrgLevelPermission(permission)) {
		const idNote = layer.id ? ` (${layer.id})` : ''
		message = `Profile "${layer.name}"${idNote} cannot use ${permission} across this org; profiles only reach the resources they were granted.`
	} else {
		const resourceType =
			resource?.type ?? profileGrantResourceTypeFor(permission)
		if (!resourceType) {
			const idNote = layer.id ? ` (${layer.id})` : ''
			message = `Profile "${layer.name}"${idNote} was not granted ${permission}${target}. Profiles cannot be granted ${permission}.`
		} else {
			const onPage =
				resourceType === 'org' ||
				resourceType === 'package' ||
				resourceType === 'chat' ||
				(resourceType === 'credential' &&
					(permission === 'secret:use' || permission === 'secret:read_local'))
					? 'under Agent profiles (/account/profiles) or '
					: ''
			const resourceIdHint =
				!resource && resourceType !== 'org'
					? `, resource_id the ${resourceType === 'chat' ? 'room' : resourceType} ID`
					: ''
			const subjectIdHint = layer.id
				? `subject_id "${layer.id}"`
				: 'subject_id the profile id'
			const grantHint = `The person it acts for can grant it ${onPage}with accessGrant (resource_type "${resourceType}"${resourceIdHint}, subject_type "profile", ${subjectIdHint}).`
			message = `Profile "${layer.name}" was not granted ${permission}${target}. ${grantHint}`
		}
	}
	const scope =
		access.credentialScopes && !access.credentialScopes.has(permission)
			? ` This token is also not scoped for ${permission}. After the grant, mint one whose scopes include it.`
			: ''
	const approval =
		permission === 'chat:answer' || permission === 'chat:approve'
			? ' Only the addressed person can approve in the Kody website.'
			: ''
	return message + scope + approval
}

/**
 * Profile denials name the credential by its display name, never its id: a
 * credential with no known name reads as "this credential".
 */
function describeProfileTarget(
	access: EffectivePermissions,
	resource: OrgResource,
	permission: OrgPermission,
) {
	if (resource.type !== 'credential') {
		return describeResource(access, resource, permission)
	}
	return resource.label && canNameResource(access, resource, permission)
		? `credential "${resource.label}"`
		: 'this credential'
}

function ownerCanGrant(
	permission: OrgPermission,
	resource: OrgResource | undefined,
) {
	if (resource) return 'An org Owner can grant it.'
	const creationKind = memberCreationKindFor(permission)
	if (creationKind) {
		const setting =
			creationKind === 'packages'
				? 'Members can create packages and apps'
				: 'Members can create credentials'
		return `An org Owner controls this: they can turn on "${setting}" in organization settings, or grant ${permission} to you or your team on the Grants page.`
	}
	if (
		isOrgWideReadPermission(permission) ||
		isOrgWideManagePermission(permission)
	) {
		return 'An org Owner can grant it org-wide on the Grants page or with accessGrant resource_type org.'
	}
	if (isGrantablePermission('org', permission)) {
		return 'An org Owner can grant it org-wide with accessGrant resource_type org.'
	}
	return 'An org Owner can grant it.'
}

function denialMessage(
	access: EffectivePermissions | null,
	code: AuthorizationDenialCode,
	permission: OrgPermission,
	resource: OrgResource | undefined,
	mintScopes: ReadonlyArray<OrgPermission> = [permission],
) {
	const target = resource
		? ` on ${describeResource(access, resource, permission)}`
		: ''
	switch (code) {
		case 'unauthenticated':
			return `Authenticated MCP user is required for this capability. It needs ${permission}.`
		case 'wrong_org':
			return resource
				? `${capitalize(describeResource(access, resource, permission))} belongs to another org.`
				: 'This resource belongs to another org.'
		case 'missing_permission':
			return `Missing ${permission}${target}. ${ownerCanGrant(permission, resource)}`
		case 'credential_scope':
			return `This credential is not scoped for ${permission}${target}. Mint a token that adds it: from Kody MCP, call cliCredentialBootstrap({ lifetime: "long", scopes: [${mintScopes.map((scope) => JSON.stringify(scope)).join(', ')}] }) and run the returned cli_command; or after \`kody login\`, run \`npx @kodycodes/cli auth bootstrap --lifetime long --scopes ${mintScopes.join(',')}\`. Use those scopes with tokenCreate only for CI/headless.`
		case 'profile_inactive':
		case 'profile_grant':
			return `This profile cannot use ${permission}${target}.`
		case 'unmappable_credentials':
			return unmappableCredentialDenialMessage(access, permission, resource, [])
		default: {
			const exhaustive: never = code
			throw new Error(`Unhandled denial code: ${String(exhaustive)}`)
		}
	}
}

/** Same authority as checkPermission, without constructing an error for every
 * unavailable action in a directory or a capability picker. */
export function allowsPermission(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource?: OrgResource,
) {
	return denialCode(access, permission, resource) === null
}

/**
 * The pure decision behind `authorize`, for callers that already hold the
 * compiled permissions and check many resources at once.
 */
export function checkPermission(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource?: OrgResource,
): AuthorizationDecision {
	const code = denialCode(access, permission, resource)
	if (!code) return { allowed: true }
	return deny({
		code,
		permission,
		access,
		resource,
		message:
			(code === 'profile_inactive' || code === 'profile_grant'
				? profileDenialMessage(access, permission, resource)
				: code === 'unmappable_credentials'
					? unmappableCredentialDenialMessage(
							access,
							permission,
							resource,
							unmappableCredentialLock(access, permission, resource) ?? [],
						)
					: null) ??
			denialMessage(
				access,
				code,
				permission,
				resource,
				credentialMintScopes(access, permission),
			),
	})
}

const packageVisibilityPermissions: ReadonlyArray<OrgPermission> = [
	'package:read',
	'package:execute',
	'package:write',
]

/**
 * Only the profile-chain layer of `checkPermission` (ADR 0092), for a Use
 * check that decides person access another way (a granted personal
 * credential).
 */
export function checkProfileChain(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource?: OrgResource,
): AuthorizationDecision {
	const blocked = profileChainBlock(access, permission, resource)
	if (!blocked) return { allowed: true }
	return deny({
		code: blocked.code,
		permission,
		access,
		resource,
		message:
			profileDenialMessage(access, permission, resource) ??
			denialMessage(access, blocked.code, permission, resource),
	})
}

/** A package is visible with effective Read, Execute, or Write access. */
export function canSeeResource(
	access: EffectivePermissions,
	resource: OrgResource,
) {
	return packageVisibilityPermissions.some(
		(permission) => denialCode(access, permission, resource) === null,
	)
}

/**
 * Which rows of one resource type a list, search, or history may return for
 * `permission`. Owners and org-level holders see every row; anyone else sees
 * only resources they hold a grant on. The surface check passes on a single
 * resource grant, so a list that skips this returns the whole org.
 */
export type ResourceListScope =
	| { kind: 'all'; excluded?: ReadonlySet<string> }
	| { kind: 'granted'; ids: ReadonlySet<string> }

function holdsOrgWide(access: EffectivePermissions, permission: OrgPermission) {
	if (access.credentialScopes && !access.credentialScopes.has(permission)) {
		return false
	}
	const chain = access.profileChain
	if (
		chain &&
		(chain.inactive ||
			chain.layers.length === 0 ||
			!chain.layers.every((layer) => layer.orgPermissions.has(permission)))
	) {
		return false
	}
	return access.isOwner || access.permissions.has(permission)
}

export function resourceListScope(
	access: EffectivePermissions,
	permission: OrgPermission,
	resourceType: OrgGrantResourceType,
): ResourceListScope {
	const ids = new Set<string>()
	if (access.credentialScopes && !access.credentialScopes.has(permission)) {
		return { kind: 'granted', ids }
	}
	if (holdsOrgWide(access, permission)) return { kind: 'all' }
	const prefix = `${resourceType}:`
	const chain = access.profileChain
	if (chain) {
		const [self, ...ancestors] = chain.layers
		if (chain.inactive || !self) return { kind: 'granted', ids }
		const personAll = access.isOwner || access.permissions.has(permission)
		for (const [key, granted] of self.resourcePermissions) {
			if (!key.startsWith(prefix) || !granted.has(permission)) continue
			if (
				!ancestors.every((layer) =>
					layer.resourcePermissions.get(key)?.has(permission),
				)
			) {
				continue
			}
			if (!personAll && !access.resourcePermissions.get(key)?.has(permission)) {
				continue
			}
			if (unmappableLockedKey(access, permission, key)) continue
			ids.add(key.slice(prefix.length))
		}
		return { kind: 'granted', ids }
	}
	for (const [key, granted] of access.resourcePermissions) {
		if (key.startsWith(prefix) && granted.has(permission)) {
			if (unmappableLockedKey(access, permission, key)) continue
			ids.add(key.slice(prefix.length))
		}
	}
	return { kind: 'granted', ids }
}

function unmappableLockedKey(
	access: EffectivePermissions,
	permission: OrgPermission,
	key: string,
) {
	return (
		!hasOwnerAuthority(access) &&
		isUnmappableCredentialLockedPermission(permission) &&
		(access.unmappableCredentialLocks?.has(key) ?? false)
	)
}

export function listScopeIncludes(scope: ResourceListScope, id: string) {
	return scope.kind === 'all' ? !scope.excluded?.has(id) : scope.ids.has(id)
}

/**
 * Search visibility for non-package resources: a row shows when the request
 * holds any of `permissions` on it (org-wide or by grant).
 */
export function resourceVisibility(
	access: EffectivePermissions,
	resourceType: OrgGrantResourceType,
	permissions: ReadonlyArray<OrgPermission>,
): (id: string) => boolean {
	const scopes = permissions.map((permission) =>
		resourceListScope(access, permission, resourceType),
	)
	return (id) => scopes.some((scope) => listScopeIncludes(scope, id))
}

function requireRequest(
	ctx: { request: RequestContext | null },
	permission: OrgPermission,
): RequestContext {
	if (ctx.request) return ctx.request
	throw new AuthorizationError({
		code: 'unauthenticated',
		permission,
		orgId: null,
		resource: null,
		message: denialMessage(null, 'unauthenticated', permission, undefined),
	})
}

export async function loadResourceListScope(
	ctx: { env: Env; request: RequestContext | null },
	permission: OrgPermission,
	resourceType: OrgGrantResourceType,
): Promise<ResourceListScope> {
	const request = requireRequest(ctx, permission)
	const access = await computeEffectivePermissions({ env: ctx.env, request })
	const scope = resourceListScope(access, permission, resourceType)
	if (
		resourceType !== 'credential' ||
		!pinnedConnectionExplicitPermissions.has(permission)
	)
		return scope
	const pinned = await loadPinnedConnectionPermissions(ctx.env.APP_DB, request)
	if (pinned.size === 0) return scope
	const explicitAccess = { ...access, pinnedConnectionPermissions: pinned }
	const excluded = new Set<string>()
	const ids = scope.kind === 'granted' ? new Set(scope.ids) : null
	for (const id of pinned.keys()) {
		if (
			denialCode(explicitAccess, permission, {
				orgId: request.org.id,
				type: 'credential',
				id,
			}) === null
		) {
			ids?.add(id)
		} else {
			excluded.add(id)
			ids?.delete(id)
		}
	}
	return ids ? { kind: 'granted', ids } : { kind: 'all', excluded }
}

/**
 * For surfaces that read or change org-wide state of a resource type (run
 * history, workflow runs, bulk triage): a grant on one resource is not enough.
 */
export async function authorizeOrgWide(
	ctx: { env: Env; request: RequestContext | null },
	permission: OrgPermission,
): Promise<void> {
	const request = requireRequest(ctx, permission)
	const access = await computeEffectivePermissions({ env: ctx.env, request })
	const decision = checkOrgWide(access, permission)
	if (!decision.allowed) throw decision.error
}

/**
 * The pure decision behind `authorizeOrgWide`. Only a credential whose actor
 * already holds `permission` org-wide gets the mint-a-token hint; otherwise a
 * new token cannot help and the denial is the role's.
 */
export function checkOrgWide(
	access: EffectivePermissions,
	permission: OrgPermission,
): AuthorizationDecision {
	if (holdsOrgWide(access, permission)) return { allowed: true }
	const roleHoldsOrgWide = access.isOwner || access.permissions.has(permission)
	const blocked = roleHoldsOrgWide
		? profileChainBlock(access, permission, undefined)
		: null
	if (
		roleHoldsOrgWide &&
		access.profileChain &&
		(blocked ||
			!access.profileChain.layers.every((l) =>
				l.orgPermissions.has(permission),
			))
	) {
		const code = blocked?.code ?? 'profile_grant'
		return deny({
			code,
			permission,
			access,
			resource: undefined,
			message:
				profileDenialMessage(access, permission, undefined, {
					orgWide: true,
				}) ??
				`This profile cannot use ${permission} across this org; profiles only reach the resources they were granted.`,
		})
	}
	if (roleHoldsOrgWide) {
		return deny({
			code: 'credential_scope',
			permission,
			access,
			resource: undefined,
			message: denialMessage(
				access,
				'credential_scope',
				permission,
				undefined,
				credentialMintScopes(access, permission),
			),
		})
	}
	return deny({
		code: 'missing_permission',
		permission,
		access,
		resource: undefined,
		message: `Missing ${permission} across this org. A grant on one resource does not cover org-wide reads. ${ownerCanGrant(permission, undefined)}`,
	})
}

/**
 * Whether `access` may read the org's private plain repos (`user_repos`):
 * their source, icons, and inventory. Plain repos are not a grantable
 * resource type, so this takes org-wide `package:read`; membership alone or a
 * grant on one package is not enough. Every surface that shows a private plain
 * repo uses this one decision.
 */
export function canReadPrivatePlainRepos(access: EffectivePermissions) {
	return checkOrgWide(access, 'package:read').allowed
}

/** A resource in the request's own org, keyed the way grants store it. */
export function orgResource(
	request: RequestContext,
	type: OrgGrantResourceType,
	id: string,
	label?: string,
): OrgResource {
	return { type, id, orgId: request.org.id, label }
}

/**
 * The org resource for a saved package, bound to the org that owns it
 * (`saved_packages.user_id`). A package from another org is denied with
 * `wrong_org`.
 */
export function packageResource(input: {
	id: string
	userId: string
	label?: string
}): OrgResource {
	return {
		type: 'package',
		id: input.id,
		orgId: ownerIdFromStored(input.userId),
		label: input.label,
	}
}

/**
 * The one read check for a resolved saved package: `package:read`, needed for
 * its source files, manifest, export contracts, and detail record. Call it
 * once the package row is known, before loading any of those.
 */
export async function authorizePackageRead(
	ctx: { env: Env; request: RequestContext | null },
	pkg: { id: string; userId: string; label?: string },
): Promise<void> {
	await authorize(ctx, 'package:read', packageResource(pkg))
}

/**
 * The one write check for a resolved saved package (`package:write`,
 * `package:delete`, or `package:publish`). Call it once the package row is
 * known, before the mutation.
 */
export async function authorizePackageWrite(
	ctx: { env: Env; request: RequestContext | null },
	pkg: { id: string; userId: string; label?: string },
	permission:
		| 'package:write'
		| 'package:delete'
		| 'package:publish' = 'package:write',
): Promise<void> {
	await authorize(ctx, permission, packageResource(pkg))
}

/**
 * The one check for creating a saved package (`packageSave` and
 * `packageGetGitRemote` when the package does not exist yet, `communityFork`,
 * `repoPromoteToPackage`). Creation needs org-level `package:create`, never
 * org-wide `package:write`, which no org grant can hold. Writes to existing
 * packages stay on `authorizePackageWrite`.
 */
export async function authorizePackageCreate(ctx: {
	env: Env
	request: RequestContext | null
}): Promise<void> {
	await authorize(ctx, 'package:create')
}

const requestPermissionsStorage = new AsyncLocalStorage<
	| {
			access: EffectivePermissions
			request?: RequestContext
	  }
	| undefined
>()

/**
 * Bind the request's permissions for deep call sites that do not carry a
 * caller context (package import resolution). No request binds nothing.
 */
export async function runWithRequestPermissions<T>(
	ctx: { env: Env; request: RequestContext | null },
	run: () => Promise<T>,
): Promise<T> {
	if (!ctx.request) return await run()
	const access = await computeEffectivePermissions({
		env: ctx.env,
		request: ctx.request,
	})
	return await requestPermissionsStorage.run(
		{ access, request: ctx.request },
		run,
	)
}

/**
 * Bind permissions that were computed elsewhere, so work handed to another
 * isolate runs under the binding its caller had. Undefined binds nothing.
 */
export async function runWithBoundPermissions<T>(
	access: EffectivePermissions | undefined,
	run: () => Promise<T>,
): Promise<T> {
	if (!access) return await run()
	return await requestPermissionsStorage.run({ access }, run)
}

/** The permissions bound by `runWithRequestPermissions`, if any. */
export function getRequestPermissions(): EffectivePermissions | undefined {
	return requestPermissionsStorage.getStore()?.access
}

/** Run trusted platform maintenance outside the operator's org permissions. */
export function runWithoutRequestPermissions<T>(run: () => Promise<T>) {
	return requestPermissionsStorage.run(undefined, run)
}

export function getPermissionRequest(): RequestContext | undefined {
	return requestPermissionsStorage.getStore()?.request
}

/**
 * The one org access check (docs/contributing/architecture/authorization.md).
 * Without `resource` it checks whether the permission is held anywhere in
 * the org. Use `authorizeOrgWide` for org-wide actions. Throws
 * `AuthorizationError` on denial. Site-admin checks are separate.
 */
export async function authorize(
	ctx: { env: Env; request: RequestContext | null },
	permission: OrgPermission,
	resource?: OrgResource,
): Promise<void> {
	if (!ctx.request) {
		throw new AuthorizationError({
			code: 'unauthenticated',
			permission,
			orgId: null,
			resource: resource ?? null,
			message: denialMessage(null, 'unauthenticated', permission, resource),
		})
	}
	const [access, pinnedConnectionPermissions] = await Promise.all([
		computeEffectivePermissions({
			env: ctx.env,
			request: ctx.request,
		}),
		resource?.type === 'credential' &&
		resource.orgId === ctx.request.org.id &&
		pinnedConnectionExplicitPermissions.has(permission)
			? loadPinnedConnectionPermissions(
					ctx.env.APP_DB,
					ctx.request,
					resource.id,
				)
			: undefined,
	])
	const decision = checkPermission(
		pinnedConnectionPermissions
			? { ...access, pinnedConnectionPermissions }
			: access,
		permission,
		resource,
	)
	if (!decision.allowed) throw decision.error
}

/** `authorize` as a yes or no, for a surface that hides what it would refuse. */
export async function isAuthorized(
	ctx: { env: Env; request: RequestContext | null },
	permission: OrgPermission,
	resource?: OrgResource,
): Promise<boolean> {
	try {
		await authorize(ctx, permission, resource)
		return true
	} catch (error) {
		if (error instanceof AuthorizationError) return false
		throw error
	}
}

/**
 * `checkPermission` for a gate only an Owner passes (approving a request
 * profile, choosing file storage). No grant reaches it, and the credential's
 * scopes and profile chain still narrow it.
 */
export function checkOwnerOnly(
	access: EffectivePermissions,
	permission: OrgPermission,
	resource?: OrgResource,
): boolean {
	return access.isOwner && checkPermission(access, permission, resource).allowed
}

/** `checkOwnerOnly` for a request, false when signed out. */
export async function isAuthorizedOwner(
	ctx: { env: Env; request: RequestContext | null },
	permission: OrgPermission,
	resource?: OrgResource,
): Promise<boolean> {
	if (!ctx.request) return false
	const access = await computeEffectivePermissions({
		env: ctx.env,
		request: ctx.request,
	})
	return checkOwnerOnly(access, permission, resource)
}

/**
 * Checks only what the request credential allows, for a write the actor makes
 * on their own data rather than on the request's org: a personal credential's
 * org grants. A token must carry `permission`.
 */
export function authorizeCredentialScope(
	request: RequestContext,
	permission: OrgPermission,
): void {
	const scopes = request.credential.scopes
	if (!scopes || scopes.includes(permission)) return
	const mintScopes = [...new Set([...scopes, permission])].sort()
	throw new AuthorizationError({
		code: 'credential_scope',
		permission,
		orgId: request.org.id,
		resource: null,
		message: denialMessage(
			null,
			'credential_scope',
			permission,
			undefined,
			mintScopes,
		),
		mintScopes,
	})
}

/**
 * What a capability or Open API operation requires. `none` declares that it
 * touches no org data (who-am-I, static guides, site-admin tools, which
 * `requiredRole` gates instead). A list passes when any one is held, for a
 * surface whose handler picks the permission per call (create vs update).
 */
export type SurfacePermission =
	| OrgPermission
	| 'none'
	| readonly [OrgPermission, OrgPermission, ...Array<OrgPermission>]

export function surfacePermissionList(
	permission: SurfacePermission,
): ReadonlyArray<OrgPermission> {
	if (permission === 'none') return []
	return typeof permission === 'string' ? [permission] : permission
}

/**
 * A capability that needs a live person ran without one: from a triggered
 * run (cron job, webhook, subscription, inbound email), from package code one
 * of those started, or from a package app. The actor's role does not matter.
 */
export class LivePersonRequiredError extends McpCallerError {
	readonly capabilityName: string

	constructor(capabilityName: string) {
		super(
			`Capability "${capabilityName}" needs a live person. Call it from a web session, an interactive MCP or CLI call, or an ad hoc execute. It never runs from a job, webhook, subscription, or inbound email handler, or from package code one of those started, even when the person who turned that trigger on is an Owner.`,
		)
		this.name = 'LivePersonRequiredError'
		this.capabilityName = capabilityName
	}
}

/**
 * Whether a person is directly behind `request`: a web session, an MCP or
 * CLI call, or an API token they hold. Runs nested in one of those keep its
 * credential, so an ad hoc execute counts. Triggered runs keep the trigger's
 * credential down every nested run, so nothing they start counts.
 */
export function isLivePersonRequest(request: RequestContext | null): boolean {
	if (!request?.actor) return false
	const kind = request.credential.kind
	switch (kind) {
		case 'session':
		case 'mcp-oauth':
		case 'cli':
		case 'api-token':
			return true
		case 'file-storage':
		case 'package-app':
		case 'schedule':
		case 'webhook':
		case 'inbound-email':
		case 'platform-event':
		// A machine acting for the requester while their run is active is
		// never a live person (ECP 8.2), so requiresLivePerson denies.
		case 'execution-context-run':
			return false
		default: {
			const exhaustive: never = kind
			throw new Error(`Unhandled credential kind: ${String(exhaustive)}`)
		}
	}
}

export type NonInteractiveTriggerType =
	| 'job'
	| 'webhook'
	| 'subscription'
	| 'email'
	| 'package-app'
	/** A person's credential with no person resolved behind it. */
	| 'unattended'

export type NonInteractiveTrigger = {
	type: NonInteractiveTriggerType
	/**
	 * The run's credential id: the enablement id when an enablement runs it
	 * (its row names the job, endpoint, topic, or address), else the job,
	 * webhook, or event source id. Null for a package app.
	 */
	credentialId: string | null
}

/**
 * The trigger behind a request no live person made, including package code
 * one started (lineage keeps the trigger credential). Null when a live person
 * is behind `request` ({@link isLivePersonRequest}) or there is no request.
 */
export function nonInteractiveTriggerOf(
	request: RequestContext | null,
): NonInteractiveTrigger | null {
	if (!request || isLivePersonRequest(request)) return null
	const { kind, id } = request.credential
	switch (kind) {
		case 'schedule':
			return { type: 'job', credentialId: id }
		case 'webhook':
			return { type: 'webhook', credentialId: id }
		case 'platform-event':
			return { type: 'subscription', credentialId: id }
		case 'inbound-email':
			return { type: 'email', credentialId: id }
		case 'package-app':
			return { type: 'package-app', credentialId: id }
		case 'session':
		case 'mcp-oauth':
		case 'cli':
		case 'api-token':
		case 'execution-context-run':
		case 'file-storage':
			return { type: 'unattended', credentialId: id }
		default: {
			const exhaustive: never = kind
			throw new Error(`Unhandled credential kind: ${String(exhaustive)}`)
		}
	}
}

/** Refuse `capabilityName` unless a live person is behind `request`. */
export function assertLivePerson(
	request: RequestContext | null,
	capabilityName: string,
): void {
	if (!isLivePersonRequest(request)) {
		throw new LivePersonRequiredError(capabilityName)
	}
}

/**
 * The dispatch gate every capability and Open API operation passes. The
 * permission (or one from a list) must be held in the org; handlers then call `authorize` with
 * the concrete resource.
 */
export async function authorizeSurface(
	ctx: { env: Env; request: RequestContext | null },
	permission: SurfacePermission,
): Promise<void> {
	const [first, ...rest] = surfacePermissionList(permission)
	if (!first) return
	try {
		await authorize(ctx, first)
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		for (const alternative of rest) {
			const allowed = await authorize(ctx, alternative).then(
				() => true,
				(caught: unknown) => {
					if (caught instanceof AuthorizationError) return false
					throw caught
				},
			)
			if (allowed) return
		}
		throw error
	}
}
