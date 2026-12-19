import { orgAccessIncludes, type OrgAccessClaim } from './oauth-grant.ts'
import {
	loadOrgBindingForOrg,
	loadOrgBindingsForSlugs,
	listOrgsForPerson,
	type OrgBinding,
} from './repo.ts'

export type ResolveCallOrgResult =
	| { binding: OrgBinding }
	| { code: 'org_required'; orgs: Array<string> }
	| {
			code:
				| 'org_mismatch'
				| 'org_not_in_connection'
				| 'org_requires_dedicated_connection'
	  }

function orgSlug(value: string | null | undefined) {
	return value?.trim().replace(/^@/, '').toLowerCase() || null
}

export async function resolveCallOrg(input: {
	db: D1Database
	personId: string
	claim: OrgAccessClaim
	pinnedSlug?: string | null
	explicitOrg?: string | null
	resolveImportOrg?: () => Promise<string | null>
	resolveWorkspaceOrg?: () => Promise<string | null>
}): Promise<ResolveCallOrgResult> {
	const { db, personId, claim } = input
	const pin = orgSlug(input.pinnedSlug)
	const explicit = orgSlug(input.explicitOrg)
	if (pin && explicit && pin !== explicit) return { code: 'org_mismatch' }
	if (claim.mode === 'single') {
		const binding = await loadOrgBindingForOrg(db, personId, claim.orgId)
		if (!binding) return { code: 'org_not_in_connection' }
		if (
			(pin && binding.org.slug !== pin) ||
			(explicit && binding.org.slug !== explicit)
		) {
			return { code: 'org_mismatch' }
		}
		return { binding }
	}

	const excluded = new Set<string>()
	const lookup = (slugs: ReadonlyArray<string>) =>
		loadOrgBindingsForSlugs(db, personId, slugs, {
			excluded,
			includes: (id) => orgAccessIncludes(claim, id),
		})
	const target = pin ?? explicit
	if (target) {
		const binding = (await lookup([target])).get(target)
		if (binding) return { binding }
		return {
			code: excluded.has(target)
				? 'org_requires_dedicated_connection'
				: 'org_not_in_connection',
		}
	}

	const orgs = (await listOrgsForPerson(db, personId)).filter((org) =>
		orgAccessIncludes(claim, org.id),
	)
	const accessible = await lookup(orgs.map((org) => org.slug))
	if (accessible.size === 1) {
		const binding = accessible.values().next().value
		if (binding) return { binding }
	}
	for (const infer of [input.resolveImportOrg, input.resolveWorkspaceOrg]) {
		const slug = orgSlug(await infer?.())
		const binding = slug ? accessible.get(slug) : undefined
		if (binding) return { binding }
	}
	return { code: 'org_required', orgs: [...accessible.keys()] }
}

export const callOrgErrorMessages = {
	org_required: 'Specify a workspace to continue.',
	org_mismatch: 'The requested workspace does not match this connection.',
	org_not_in_connection:
		'This connection cannot access the requested workspace.',
	org_requires_dedicated_connection:
		'This workspace requires a dedicated connection.',
} as const
