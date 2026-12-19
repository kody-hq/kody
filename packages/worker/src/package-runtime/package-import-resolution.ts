import { getOrgById, loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { UserCodeError } from '#worker/user-code-error.ts'
import { getApiTokenRecord } from '#worker/api-tokens/service.ts'
import { findPublicOwnerIdentityByHandle } from '#worker/identity/user-lookup.ts'
import {
	findSavedPackageIdByOwnerRedirect,
	getSavedPackageById,
	getSavedPackageByName,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	canSeeResource,
	checkPermission,
	computeEffectivePermissions,
	getPermissionRequest,
	getRequestPermissions,
	isLivePersonRequest,
	packageResource,
} from '#worker/authorization/authorize.ts'

import { stagedTransferPackageByName } from './staged-transfer-overlay.ts'

export const packageSpecifierPrefix = 'kody:@'

export async function missingSavedPackageAdvice(input: {
	env: Env
	orgId: string
	packageName: string
}) {
	const db = input.env.APP_DB
	const org = await getOrgById(db, input.orgId)
	const scope = input.packageName.slice(1).split('/')[0]?.toLowerCase() ?? ''
	if (org && scope === org.slug.toLowerCase()) {
		return `No package by that name is saved in @${org.slug}: check the name, or save it there first.`
	}
	const owner = await visibleImportOwner({ ...input, scope })
	if (owner) {
		const { slug, canExecute } = owner
		if (!canExecute) {
			return `This package is saved in org "${slug}", but you need package:execute access there to import it. With that access, select the org with --org ${slug} (or set KODY_ORG=${slug}), or use an MCP connection for org "${slug}".`
		}
		return `This package is saved in org "${slug}". Run with --org ${slug} (or set KODY_ORG=${slug}), or use an MCP connection for org "${slug}". Imports resolve only within the selected org.`
	}
	return "Imports resolve only within the caller's org; to use a package from another org, communityFork it into this org and import the copy. If you have access to the owning org, run with --org <slug> (or set KODY_ORG), or use that org's MCP connection."
}

async function visibleImportOwner(input: {
	env: Env
	orgId: string
	packageName: string
	scope: string
}) {
	const request = getPermissionRequest()
	if (
		!request?.actor ||
		request.org.id !== input.orgId ||
		request.attribution.kind !== 'user' ||
		!isLivePersonRequest(request) ||
		request.credential.profileId
	) {
		return null
	}
	const db = input.env.APP_DB
	if (request.credential.kind === 'api-token') {
		if (!request.credential.id) return null
		const token = await getApiTokenRecord({
			db,
			userId: request.actor.userId,
			tokenId: request.credential.id,
		})
		if (token?.org_binding !== 'user') return null
	}
	const owner = await findPublicOwnerIdentityByHandle({
		db,
		handle: input.scope,
	})
	if (!owner || owner.ownerId === input.orgId) return null
	const binding = await loadOrgBindingForOrg(
		db,
		request.actor.userId,
		owner.ownerId,
	)
	if (!binding?.org.slug) return null
	const row = await getSavedPackageByName(db, {
		userId: owner.ownerId,
		name: input.packageName,
	})
	if (!row) return null
	const access = await computeEffectivePermissions({
		env: input.env,
		request: {
			...request,
			org: binding.org,
			credential: { ...request.credential, orgId: binding.org.id },
			membership: binding.role ? { role: binding.role } : null,
		},
	})
	const resource = packageResource(row)
	if (!canSeeResource(access, resource)) return null
	return {
		slug: binding.org.slug,
		canExecute: checkPermission(access, 'package:execute', resource).allowed,
	}
}

/**
 * Caller referenced a `kody:@scope/pkg` import that is not saved in this org.
 * Observability treats it like `PackageNameInputError` and keeps it off
 * Sentry (KODY-86).
 */
export class SavedPackageNotFoundError extends UserCodeError {
	constructor(packageName: string, advice: string) {
		super(`Saved package "${packageName}" was not found in this org. ${advice}`)
		this.name = 'SavedPackageNotFoundError'
	}
}

export type KodyPackageSpecifier = {
	packageName: string
	exportName: string
}

/**
 * Resolution result for a `kody:@scope/name` import. Imports resolve only
 * from the caller's own org: a package from another org must be
 * `communityFork`ed first (no cross-org execution).
 */
export type ResolvedPackageImport = {
	row: SavedPackageRecord
	/** Set when the specifier resolved through a package-transfer redirect. */
	deprecation?: string
}

/**
 * A package moved to the caller's org from another org still resolves under
 * its old `@old-org/name`, with a deprecation naming the new specifier. Only
 * callers in the package's new org follow it: imports never cross orgs.
 */
async function resolveTransferredPackageImport(input: {
	db: D1Database
	userId: string
	packageName: string
}): Promise<ResolvedPackageImport | null> {
	const scope = input.packageName.slice(1).split('/')[0] ?? ''
	if (!scope) return null
	const oldOwner = await findPublicOwnerIdentityByHandle({
		db: input.db,
		handle: scope,
	})
	if (!oldOwner || oldOwner.ownerId === input.userId) return null
	const packageId = await findSavedPackageIdByOwnerRedirect(input.db, {
		userId: oldOwner.ownerId,
		ref: input.packageName,
	})
	if (!packageId) return null
	const row = await getSavedPackageById(input.db, {
		userId: input.userId,
		packageId,
	})
	if (!row) return null
	const deprecation = `kody:${input.packageName} moved to kody:${row.name}; update the import (the old name stops resolving if @${scope} creates a package with that name).`
	console.warn('package-import-redirect', { deprecation })
	return { row, deprecation }
}

function unsupportedSpecifierError(specifier: string) {
	return new UserCodeError(`Unsupported Kody package specifier "${specifier}".`)
}

export function parseKodyPackageSpecifier(
	specifier: string,
): KodyPackageSpecifier {
	if (!specifier.startsWith(packageSpecifierPrefix)) {
		throw unsupportedSpecifierError(specifier)
	}

	const trimmed = specifier.slice(packageSpecifierPrefix.length).trim()
	if (!trimmed) {
		throw unsupportedSpecifierError(specifier)
	}

	const segments = trimmed.split('/').map((segment) => segment.trim())
	if (segments.length < 2 || segments[0] === '' || segments[1] === '') {
		throw unsupportedSpecifierError(specifier)
	}

	const scope = segments[0]
	const packageLeaf = segments[1]
	if (!scope || !packageLeaf) {
		throw unsupportedSpecifierError(specifier)
	}

	const packageName = `@${scope}/${packageLeaf}`
	const exportName = segments.slice(2).join('/').trim() || '.'

	return {
		packageName,
		exportName,
	}
}

export async function resolveSavedPackageImport(input: {
	db: D1Database
	userId: string
	specifier: string | KodyPackageSpecifier
}): Promise<ResolvedPackageImport | null> {
	const parsed =
		typeof input.specifier === 'string'
			? parseKodyPackageSpecifier(input.specifier)
			: input.specifier
	const staged = stagedTransferPackageByName(input.userId, parsed.packageName)
	if (staged) return { row: staged.row }
	const own = await getSavedPackageByName(input.db, {
		userId: input.userId,
		name: parsed.packageName,
	})
	const transferred = own
		? null
		: await resolveTransferredPackageImport({
				db: input.db,
				userId: input.userId,
				packageName: parsed.packageName,
			})
	const resolved = own ?? transferred?.row
	if (!resolved) return null
	const result: ResolvedPackageImport = transferred ?? { row: resolved }
	const access = getRequestPermissions()
	// Outside a request binding (jobs, apps, nested runtimes) → allow.
	if (!access) return result
	const decision = checkPermission(
		access,
		'package:execute',
		packageResource({
			id: resolved.id,
			userId: resolved.userId,
			label: resolved.name,
		}),
	)
	if (decision.allowed) return result
	// A package under another org's storage stays "not found". A credential
	// scope denial must name the missing scope (CLI package-graph needs it).
	if (decision.error.code === 'wrong_org') return null
	throw decision.error
}
