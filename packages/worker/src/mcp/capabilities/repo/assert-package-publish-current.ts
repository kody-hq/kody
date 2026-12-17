import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { readPackageAssetReleases } from '#worker/package-runtime/package-app-asset-store.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import { buildPublishedCommitMovedDuringPublishMessage } from '#worker/repo/publish-concurrency-caller-error.ts'

/** A build can finish after a different publish or a rollback moved the tip. */
export async function assertPackagePublishCurrent(input: {
	env: Env
	sourceId: string
	userId: OwnerId
	commit: string
	expectedAssetManifest?: string
}) {
	const source = await getEntitySourceByIdForUser(input.env.APP_DB, {
		id: input.sourceId,
		userId: input.userId,
	})
	const releases = source && readPackageAssetReleases(source)
	if (
		(input.expectedAssetManifest !== undefined &&
			(releases?.published?.hash !== input.expectedAssetManifest ||
				(releases?.serving?.hash !== input.expectedAssetManifest &&
					releases?.held?.hash !== input.expectedAssetManifest))) ||
		source?.published_commit !== input.commit ||
		(source.serving_commit !== input.commit &&
			source.held_commit !== input.commit)
	) {
		throw new McpCallerError(buildPublishedCommitMovedDuringPublishMessage())
	}
}
