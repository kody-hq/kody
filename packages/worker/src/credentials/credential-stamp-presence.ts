/**
 * Whether a package's current publish stored a credential stamp (issue #3836
 * phase 3). In an unactivated org, stamp presence selects fail-closed
 * declaration checks even if the global flag is off.
 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
 */
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import {
	hasPublishedRuntimeArtifacts,
	readPublishedCredentialStamp,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { toUnheldSourceView } from '#worker/repo/serving-commit.ts'
import { isStoredCredentialStamp } from './credential-stamp.ts'

/**
 * Missing stamp stays on the legacy path. Any stored blob, including one
 * `isStoredCredentialStamp` rejects, fail-closes so a malformed publish cannot
 * restore undeclared credential access.
 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
 */
export function storedCredentialStampEnforces(stored: unknown): boolean {
	return stored != null
}

const presenceByRequest = new WeakMap<
	RequestContext,
	Map<string, Promise<boolean>>
>()

const activationByRequest = new WeakMap<
	RequestContext,
	Map<string, Promise<boolean>>
>()

export function orgRequiresCredentialDeclarations(input: {
	env: Env
	request: RequestContext | null
	orgId: string
}): Promise<boolean> {
	const load = async () =>
		(await input.env.APP_DB.prepare(
			'SELECT 1 FROM unified_permission_coverage WHERE org_id = ? AND activated_at IS NOT NULL',
		)
			.bind(input.orgId)
			.first()) !== null
	if (!input.request) return load()
	let byOrg = activationByRequest.get(input.request)
	if (!byOrg) {
		byOrg = new Map()
		activationByRequest.set(input.request, byOrg)
	}
	let pending = byOrg.get(input.orgId)
	if (!pending) {
		pending = load().catch((error: unknown) => {
			byOrg.delete(input.orgId)
			throw error
		})
		byOrg.set(input.orgId, pending)
	}
	return pending
}

async function readServingCredentialStamp(input: {
	env: Env
	packageId: string
}): Promise<unknown> {
	if (!hasPublishedRuntimeArtifacts(input.env)) return null
	// The acting org is not the package owner for an imported dependency.
	// Stamp presence is a fact about the package, like its manifest.
	const saved = await getSavedPackageByIdInAnyOrg(
		input.env.APP_DB,
		input.packageId,
	)
	if (!saved) return null
	const row = await getEntitySourceById(input.env.APP_DB, saved.sourceId)
	// The stamp of the commit the app runs, not one held for approval.
	const source = row ? toUnheldSourceView(row) : null
	const publishedCommit = source?.published_commit
	if (!publishedCommit || source.user_id !== saved.userId) return null
	return await readPublishedCredentialStamp({
		env: input.env,
		sourceId: saved.sourceId,
		publishedCommit,
	})
}

export async function packageHasVerifiableCredentialStamp(
	input: Parameters<typeof readServingCredentialStamp>[0],
): Promise<boolean> {
	return isStoredCredentialStamp(await readServingCredentialStamp(input))
}

/**
 * True when this package's published commit has a sealed credential stamp.
 * Cached for the request. Unstamped packages stay on the legacy path.
 * Permanent: stored data or clients from before this change still exist.
 */
export async function packageCarriesCredentialStamp(input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string
}): Promise<boolean> {
	const load = async () =>
		storedCredentialStampEnforces(await readServingCredentialStamp(input))
	if (!input.request) return load()
	let byPackage = presenceByRequest.get(input.request)
	if (!byPackage) {
		byPackage = new Map()
		presenceByRequest.set(input.request, byPackage)
	}
	const cacheKey = `${input.orgId}\n${input.packageId}`
	let pending = byPackage.get(cacheKey)
	if (!pending) {
		pending = load().catch((error: unknown) => {
			byPackage.delete(cacheKey)
			throw error
		})
		byPackage.set(cacheKey, pending)
	}
	return pending
}
