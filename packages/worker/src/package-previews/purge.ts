import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { storageRunnerTransferStub } from '#worker/storage-runner.ts'
import { purgePackagePreviewRealtime } from '#worker/package-runtime/realtime-session.ts'
import { deletePackagePreviewArtifact } from './artifact.ts'
import {
	deferPackagePreviewPurge,
	deletePurgedPackagePreview,
	deletePurgedPreviewBucket,
	listPackagePreviewsForPurge,
	listPreviewBucketsForPurge,
} from './repo.ts'

export async function purgePackagePreviews(env: Env, now: Date) {
	const db = env.APP_DB
	const cutoff = new Date(now.getTime() - 5 * 60_000).toISOString()
	const retryAt = new Date(now.getTime() + 5 * 60_000).toISOString()
	const deadline = Date.now() + 20_000
	let clearedBuckets = 0
	let failures = 0
	for (const preview of await listPackagePreviewsForPurge(
		db,
		cutoff,
		now.toISOString(),
	)) {
		if (Date.now() >= deadline) break
		const previewDeadline = Math.min(deadline, Date.now() + 3_000)
		try {
			await deferPackagePreviewPurge(db, preview.id, retryAt)
			for (const bucket of await listPreviewBucketsForPurge(
				db,
				preview.id,
				Boolean(preview.terminal),
			)) {
				if (Date.now() >= previewDeadline) break
				const result = await withDeadline(
					{
						label: 'preview_storage.purge',
						timeoutMs: previewDeadline - Date.now(),
					},
					() =>
						storageRunnerTransferStub({
							env,
							userId: ownerIdFromStored(preview.org_id),
							storageId: bucket.storage_id,
						}).purgePreviewStorage(),
				)
				if (!result.purged)
					throw new Error('Cannot purge active or non-preview storage.')
				await deletePurgedPreviewBucket(db, preview.id, bucket.storage_id)
				clearedBuckets++
			}
			if (!preview.terminal || Date.now() >= previewDeadline) continue
			if (preview.artifact_digest) {
				const realtime = await purgePackagePreviewRealtime({
					env,
					userId: ownerIdFromStored(preview.org_id),
					previewId: preview.id,
					timeoutMs: previewDeadline - Date.now(),
				})
				if (!realtime.purged)
					throw new Error('Cannot purge active preview realtime.')
				await withDeadline(
					{
						label: 'preview_artifact.purge',
						timeoutMs: previewDeadline - Date.now(),
					},
					() => deletePackagePreviewArtifact(env, preview.id),
				)
			}
			await deletePurgedPackagePreview(db, preview.id, cutoff)
		} catch (error) {
			failures++
			console.warn('package-preview-purge-failed', { id: preview.id, error })
		}
	}
	return { clearedBuckets, failures }
}
