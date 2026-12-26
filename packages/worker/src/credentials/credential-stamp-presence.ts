import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	hasPublishedRuntimeArtifacts,
	readPublishedCredentialStamp,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'

/**
 * Any stored blob, including an invalid stamp, removes the unstamped author
 * exemption so a malformed stamp cannot restore undeclared credential access.
 */
export function storedCredentialStampEnforces(stored: unknown): boolean {
	return stored != null
}

/**
 * True when the commit this package runs has a sealed credential stamp.
 * Enforcement caches the answer for the request.
 */
export async function packageCarriesCredentialStamp(input: {
	env: Env
	/**
	 * The package's own row. The acting org is not the owner of an imported
	 * dependency, and stamp presence is a fact about the package.
	 */
	saved: Pick<SavedPackageRecord, 'sourceId' | 'userId'>
	/**
	 * The package's source as `toUnheldSourceView` gives it, so a commit held
	 * for approval is never read. Called only when a stamp can exist.
	 */
	unheldSource: () => Promise<Pick<
		EntitySourceRow,
		'published_commit' | 'user_id'
	> | null>
}): Promise<boolean> {
	if (!hasPublishedRuntimeArtifacts(input.env)) return false
	const source = await input.unheldSource()
	const publishedCommit = source?.published_commit
	if (!publishedCommit || source.user_id !== input.saved.userId) return false
	const stored = await readPublishedCredentialStamp({
		env: input.env,
		sourceId: input.saved.sourceId,
		publishedCommit,
	})
	return storedCredentialStampEnforces(stored)
}
