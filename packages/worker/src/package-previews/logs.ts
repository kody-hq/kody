import { z } from 'zod'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { notFound } from '#worker/open-api/errors.ts'
import { getActivePackagePreview, listPreviewRuns } from './repo.ts'

export const previewLogsSchema = z
	.object({
		id: z.string().regex(/^[a-f0-9]{32}$/),
		after: z.number().int().nonnegative().optional(),
	})
	.strict()

export const previewLogsResultSchema = z.object({
	runs: z.array(
		z.object({
			sequence: z.number().int(),
			run_id: z.string(),
			artifact_digest: z.string(),
			surface: z.string(),
			status: z.enum(['success', 'error']),
			finished_at: z.string(),
			logs: z.array(z.object({ level: z.string(), message: z.string() })),
		}),
	),
	next_after: z.number().int().nonnegative(),
})

export async function readPreviewLogs(
	ctx: { env: Env; request: RequestContext | null },
	input: z.infer<typeof previewLogsSchema>,
) {
	const { env, request } = ctx
	const row = await getActivePackagePreview({ db: env.APP_DB, id: input.id })
	const orgId = request?.org.id
	if (
		!orgId ||
		!request.membership ||
		row?.org_id !== orgId ||
		!row.artifact_digest
	)
		throw notFound('Preview not found.')
	await authorizePackageWrite(ctx, { id: row.source_package_id, userId: orgId })
	const runs = await listPreviewRuns({
		db: env.APP_DB,
		id: row.id,
		orgId,
		after: input.after,
	})
	return { runs, next_after: runs.at(-1)?.sequence ?? input.after ?? 0 }
}
