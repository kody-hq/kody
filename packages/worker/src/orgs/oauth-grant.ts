/**
 * Org id and person id stamped onto new MCP OAuth grants (props + metadata).
 * Public surfaces show slugs; these ids are the internal grant binding
 * (ADR 0064). `personId` names the person the grant acts as without relying
 * on `userId` doubling as the personal org id.
 */
export type OrgAccessClaim =
	| { mode: 'all' }
	| { mode: 'selected'; orgIds: Array<string> }
	| { mode: 'single'; orgId: string }

export const maxSelectedOrgs = 25

type GrantBinding = {
	personId: string
	orgAccess: OrgAccessClaim
	orgId?: string
	orgSlug?: string
	homeOrgId?: string
	profileId?: string
	orgAccessVersion?: number
}

export function grantBindingFields(input: {
	orgId: string
	personId: string
	orgAccess?: OrgAccessClaim
	orgSlug?: string | null
	profileId?: string | null
	orgAccessVersion?: number
}): {
	props: GrantBinding
	metadata: GrantBinding
} {
	const orgAccess = parseOrgAccessClaim(
		input.profileId
			? { mode: 'single', orgId: input.orgId }
			: (input.orgAccess ?? { mode: 'single', orgId: input.orgId }),
	)
	if (
		!orgAccess ||
		(orgAccess.mode === 'selected' &&
			(!orgAccess.orgIds.length ||
				!validOrgAccessVersion(input.orgAccessVersion)))
	) {
		throw new Error('Invalid workspace access claim.')
	}
	const binding: GrantBinding = {
		personId: input.personId,
		orgAccess,
		...(orgAccess.mode === 'single'
			? {
					orgId: orgAccess.orgId,
					...(input.orgSlug ? { orgSlug: input.orgSlug } : {}),
				}
			: { homeOrgId: input.orgId }),
		...(input.profileId ? { profileId: input.profileId } : {}),
		...(orgAccess.mode === 'selected'
			? { orgAccessVersion: input.orgAccessVersion }
			: {}),
	}
	return {
		props: { ...binding },
		metadata: { ...binding },
	}
}

function validOrgAccessVersion(version: unknown): version is number {
	return (
		typeof version === 'number' && Number.isSafeInteger(version) && version >= 0
	)
}

export function readOrgAccessVersion(value: unknown): number | null {
	if (!value || typeof value !== 'object' || !('orgAccessVersion' in value))
		return null
	return validOrgAccessVersion(value.orgAccessVersion)
		? value.orgAccessVersion
		: null
}

function readStringField(value: unknown, key: string): string | null {
	if (!value || typeof value !== 'object') return null
	const field = (value as Record<string, unknown>)[key]
	if (typeof field !== 'string') return null
	const trimmed = field.trim()
	return trimmed.length > 0 ? trimmed : null
}

export function readGrantOrgSlug(value: unknown) {
	return readStringField(value, 'orgSlug')
}

export function readGrantProfileId(value: unknown): string | null {
	if (!value || typeof value !== 'object' || !('profileId' in value))
		return null
	return typeof value.profileId === 'string' ? value.profileId : ''
}

export function grantAccessAuditReason(value: unknown, base?: string): string {
	const mode = readOrgAccessClaim(value)?.mode ?? 'unknown'
	const profile = readGrantProfileId(value)
	return [base, `org_access:${mode}`, profile ? `profile:${profile}` : null]
		.filter(Boolean)
		.join(' ')
}

export function parseOrgAccessClaim(value: unknown): OrgAccessClaim | null {
	if (!value || typeof value !== 'object') return null
	const claim = value as Record<string, unknown>
	if (claim.mode === 'all') return { mode: 'all' }
	if (claim.mode === 'single') {
		const orgId = readStringField(claim, 'orgId')
		return orgId ? { mode: 'single', orgId } : null
	}
	if (claim.mode !== 'selected' || !Array.isArray(claim.orgIds)) return null
	const ids: Array<unknown> = claim.orgIds
	if (
		ids.length > maxSelectedOrgs ||
		!ids.every((id): id is string => typeof id === 'string' && !!id.trim())
	) {
		return null
	}
	return { mode: 'selected', orgIds: [...new Set(ids.map((id) => id.trim()))] }
}

export function readOrgAccessClaim(value: unknown): OrgAccessClaim | null {
	if (
		!value ||
		typeof value !== 'object' ||
		grantHasRetiredConnectionProfile(value)
	)
		return null
	const legacyOrgId = readStringField(value, 'orgId')
	const claim =
		'orgAccess' in value
			? parseOrgAccessClaim(value.orgAccess)
			: legacyOrgId
				? { mode: 'single' as const, orgId: legacyOrgId }
				: null
	if (readGrantProfileId(value) !== null && claim?.mode !== 'single')
		return null
	return claim
}

export function orgAccessIncludes(claim: OrgAccessClaim, orgId: string) {
	return (
		claim.mode === 'all' ||
		(claim.mode === 'single'
			? claim.orgId === orgId
			: claim.orgIds.includes(orgId))
	)
}

export function grantCoversConsent(input: {
	metadata: unknown
	orgAccess: OrgAccessClaim
	profileId?: string | null
}) {
	if (readGrantProfileId(input.metadata) !== (input.profileId ?? null))
		return false
	const existing = readOrgAccessClaim(input.metadata)
	if (!existing) return false
	if (existing.mode === 'all') return true
	if (input.orgAccess.mode === 'all') return false
	if (input.orgAccess.mode === 'single') {
		return orgAccessIncludes(existing, input.orgAccess.orgId)
	}
	return input.orgAccess.orgIds.every((id) => orgAccessIncludes(existing, id))
}

export function readOrgIdFromGrantProps(props: unknown): string | null {
	const claim = readOrgAccessClaim(props)
	if (!claim) return null
	return claim.mode === 'single'
		? claim.orgId
		: readStringField(props, 'homeOrgId')
}

export function readOrgIdFromGrantMetadata(metadata: unknown): string | null {
	const claim = readOrgAccessClaim(metadata)
	return claim?.mode === 'single' ? claim.orgId : null
}

export function grantMatchesConsentOrg(input: {
	metadata: unknown
	userId: string
	orgId: string
}): boolean {
	const bound = readOrgIdFromGrantMetadata(input.metadata)
	return bound === input.orgId
}

/**
 * Grants stamped with a retired connection profile were narrowed to that
 * profile's resources. Connection profiles no longer exist, so such a grant
 * is refused rather than widened to the whole person.
 */
export function grantHasRetiredConnectionProfile(props: unknown): boolean {
	if (!props || typeof props !== 'object') return false
	const value = (props as { connectionProfileName?: unknown })
		.connectionProfileName
	return typeof value === 'string' && value.trim().length > 0
}
