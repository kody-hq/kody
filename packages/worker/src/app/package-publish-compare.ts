import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { loadPublicTreeFiles } from '#app/package-files-data.ts'
import { readArtifactTreeAtCommit } from '#worker/repo/artifact-file.ts'
import { omitKodyIgnoredFiles } from '#worker/repo/kodyignore.ts'

/** Compare what publish retains on both sides of the diff. A pending commit
 * normally has no stored snapshot. Use the same pinned, filtered read as the
 * publish checks so an ignored build input cannot force a full Git fetch. */
export async function loadPublishComparison(input: {
	env: Env
	request: Request
	sourceId: string
	sourceRepoId: string | null
	sourceRoot: string
	publishedCommit: string | null
	pendingCommit: string | null
}) {
	async function load(
		commit: string | null,
	): Promise<{ files: Record<string, string>; resolved: boolean }> {
		if (!commit) return { files: {}, resolved: false }
		const publicTree = await loadPublicTreeFiles({
			env: input.env,
			request: input.request,
			sourceId: input.sourceId,
			sourceRepoId: input.sourceRepoId,
			commit,
			pinnedCommit: commit,
		})
		if (Object.keys(publicTree.files).length > 0) {
			// Older and authoring snapshots can still contain ignored inputs.
			return {
				files: omitKodyIgnoredFiles(publicTree.files, input.sourceRoot),
				resolved: true,
			}
		}
		if (!input.sourceRepoId) return { files: {}, resolved: false }
		try {
			const files = await readArtifactTreeAtCommit({
				env: input.env,
				repoId: input.sourceRepoId,
				publishSourceRoot: input.sourceRoot,
				commit,
			})
			if (files == null) return { files: {}, resolved: false }
			return { files, resolved: true }
		} catch (error) {
			reportHandledError('load-publish-compare-tree-artifact-read', error)
			return { files: {}, resolved: false }
		}
	}

	// Don't stage two sets of concurrent blob batches in the same isolate.
	return [
		await load(input.publishedCommit),
		await load(input.pendingCommit),
	] as const
}
