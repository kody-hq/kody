import { isOwnerRole } from '#worker/orgs/admin-role-rules.ts'
import {
	planOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
} from '#worker/orgs/org-audit-outbox.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { isProductionRuntime } from '#app/deployment-env.ts'

export function idleJobsEnabled(env: Env) {
	return isProductionRuntime(env)
}

export async function listIdleJobs(
	env: Env,
	request: RequestContext,
	visiblePackageIds?: Array<string>,
) {
	if (!idleJobsEnabled(env) || visiblePackageIds?.length === 0) return []
	const filter = visiblePackageIds
		? 'AND id IN (SELECT value FROM json_each(?))'
		: ''
	const { results } =
		await env.APP_DB.prepare(`SELECT id,name,jobs_warned_at AS warnedAt,jobs_paused_at AS pausedAt
 FROM saved_packages WHERE user_id=? AND jobs_warned_at IS NOT NULL AND deleted_at IS NULL ${filter} ORDER BY name,id`)
			.bind(
				request.org.id,
				...(visiblePackageIds ? [JSON.stringify(visiblePackageIds)] : []),
			)
			.all<{
				id: string
				name: string
				warnedAt: string
				pausedAt: string | null
			}>()
	const canManage = isOwnerRole(request.membership?.role)
	return results.map((row) => ({ ...row, canManage }))
}

export async function keepPackageJobs(
	db: D1Database,
	request: RequestContext,
	input: { packageId: string; warnedAt: string },
) {
	if (!isOwnerRole(request.membership?.role))
		throw new Error('Only workspace owners can resume jobs.')
	const orgId = request.org.id
	const row = await db
		.prepare(`SELECT jobs_paused_at, idle_job_count FROM saved_packages
 WHERE id=? AND user_id=? AND jobs_warned_at=? AND deleted_at IS NULL`)
		.bind(input.packageId, orgId, input.warnedAt)
		.first<{ jobs_paused_at: string | null; idle_job_count: number }>()
	if (!row) return
	const update = db
		.prepare(`UPDATE saved_packages SET jobs_warned_at=NULL,jobs_paused_at=NULL,
 output_used_at=?,jobs_checked_at=NULL,idle_job_count=NULL WHERE id=? AND user_id=? AND jobs_warned_at=? AND jobs_paused_at IS ? AND deleted_at IS NULL`)
		.bind(
			new Date().toISOString(),
			input.packageId,
			orgId,
			input.warnedAt,
			row.jobs_paused_at,
		)
	const [result] = await db.batch([
		update,
		idleJobsAudit(
			db,
			orgId,
			input.packageId,
			row.jobs_paused_at ? 'resumed' : 'kept',
			row.idle_job_count,
			request,
		),
	])
	if (!result?.meta.changes)
		throw new Error('Job state changed. Refresh Jobs and try again.')
}

// Pair the event with the conditional transition in the same transaction.
// Group by action and distinct org, and sum details.jobs for volume.
export function idleJobsAudit(
	db: D1Database,
	orgId: string,
	packageId: string,
	action: 'warned' | 'paused' | 'kept' | 'resumed',
	jobs: number,
	request?: RequestContext,
	admin?: { userId: string; reason: string },
) {
	const plan = planOrgAuditOutbox(
		{
			actorUserId: admin?.userId ?? request?.actor?.userId ?? null,
			actorUsername: null,
			credentialKind: request?.credential.kind ?? null,
			credentialId: null,
		},
		{
			orgId,
			action: 'unused_jobs.' + action,
			resourceType: 'package',
			resourceId: packageId,
			details: admin ? { jobs, reason: admin.reason } : { jobs },
		},
	)
	return orgAuditOutboxInsertStatement(db, plan, { onlyIfChanged: true })
}
