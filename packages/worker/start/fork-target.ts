import type { RepositoryOwnerOption } from '#universal/repository-create.ts'

/** The open Fork into chooser: forkable orgs and the preselected slug. */
export type ForkTargetChoice = {
	owners: Array<RepositoryOwnerOption>
	selected: string
	unavailableOrg?: string
}

/** The `org` a fork request sends for a picked slug; personal sends null. */
export function forkOrgForSlug(
	owners: Array<RepositoryOwnerOption>,
	slug: string,
): string | null {
	const owner = owners.find((option) => option.slug === slug)
	if (!owner) throw new Error('Choose an available workspace.')
	return owner.personal ? null : owner.slug
}

/**
 * Pressing Fork: skip the chooser only for a single matching destination.
 * An unavailable workspace in a shared link requires explicit confirmation.
 * `currentOrg` is that pick, null for personal.
 */
export async function pressFork(input: {
	loadOwners: () => Promise<Array<RepositoryOwnerOption>>
	currentOrg: string | null
	fork: (org: string | null) => Promise<void> | void
	choose: (choice: ForkTargetChoice) => void
}) {
	const owners = await input.loadOwners()
	const [only] = owners
	if (!only) throw new Error('No workspace is available for this fork.')
	const current = input.currentOrg?.toLowerCase()
	const picked = owners.find((owner) => owner.slug.toLowerCase() === current)
	if (owners.length === 1 && (!current || picked)) {
		await input.fork(forkOrgForSlug(owners, only.slug))
		return
	}
	const personal = owners.find((owner) => owner.personal)
	input.choose({
		owners,
		selected: (picked ?? personal ?? only).slug,
		...(current && !picked ? { unavailableOrg: current } : {}),
	})
}
