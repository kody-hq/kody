import { routes } from '#universal/routes.ts'
import type { PackageRepoShell } from './package-repo-shell.ts'

/** One fork row on `/@owner/kody-id/forks`, already filtered for the viewer. */
export type PackageForkView = {
	id: string
	name: string
	href: string
	description: string
	/** Private or hidden: shown only because this viewer can read it. */
	isPrivate: boolean
	createdAt: string
	ownerSlug: string
	ownerDisplayName: string | null
	ownerAvatarUrl: string | null
	iconUrl: string | null
}

export type PackageForksLoaderData = {
	ok: true
	shell: PackageRepoShell
	forks: Array<PackageForkView>
	/** Forks this viewer may see; can exceed `forks.length` past the page cap. */
	total: number
}

export function packageForksHref(input: { username: string; kodyId: string }) {
	return routes.communityPackageForks.href(input)
}
