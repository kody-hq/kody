import { z } from 'zod'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { invalidRequest, notFound } from '#worker/open-api/errors.ts'
import { storageRunnerRpc } from '#worker/storage-runner.ts'
import { getActivePackagePreview, listActivePreviewStorage } from './repo.ts'
import { isPackagePreviewRunnable } from './prod-review.ts'
import { previewIdFromRuntimeStorageId } from './runtime-identity.ts'

export const previewStorageInspectSchema = z
	.object({
		id: z.string().regex(/^[a-f0-9]{32}$/),
		bucket: z.string().max(1024).optional(),
		after: z.string().max(2048).optional(),
	})
	.strict()

export async function inspectPreviewStorage(
	ctx: { env: Env; request: RequestContext | null },
	input: z.infer<typeof previewStorageInspectSchema>,
) {
	const { env, request } = ctx
	const row = await getActivePackagePreview({ db: env.APP_DB, id: input.id })
	const orgId = request?.org.id
	if (
		!orgId ||
		!request.membership ||
		row?.org_id !== orgId ||
		!row.artifact_digest ||
		!(await isPackagePreviewRunnable(env, row))
	)
		throw notFound('Preview not found.')
	await authorizePackageWrite(ctx, { id: row.source_package_id, userId: orgId })
	const buckets = await listActivePreviewStorage({
		db: env.APP_DB,
		id: row.id,
		orgId,
		artifactDigest: row.artifact_digest,
	})
	if (input.bucket === undefined) {
		if (input.after !== undefined)
			throw invalidRequest('Storage pagination requires a bucket.')
		return { preview_id: row.id, artifact_digest: row.artifact_digest, buckets }
	}
	if (
		previewIdFromRuntimeStorageId(input.bucket) !== row.id ||
		!buckets.includes(input.bucket)
	)
		throw notFound('Preview storage bucket not found.')
	const storage = storageRunnerRpc({
		env,
		userId: orgId,
		storageId: input.bucket,
	})
	const page = await withDeadline(
		{
			label: 'package_preview.storage_inspect',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => storage.listValues({ pageSize: 8, startAfter: input.after }),
	)
	return {
		preview_id: row.id,
		artifact_digest: row.artifact_digest,
		bucket: input.bucket,
		...page,
	}
}
