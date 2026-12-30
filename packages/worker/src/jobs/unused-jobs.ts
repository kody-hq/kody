import { idleJobsAudit } from './idle-job-controls.ts'
import { isProductionRuntime } from '#app/deployment-env.ts'
import { renderTransactionalEmail } from '#app/email/template.ts'
import { routes } from '#universal/routes.ts'
import { systemMailConfig } from '#worker/email/system-mail-config.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { loadOrgOwnerRecipientEmails } from '#worker/orgs/owner-emails.ts'
import { jobsData } from './jobs-data.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'

type Candidate = {
	id: string
	user_id: string
	name: string
	slug: string
	jobs_checked_at: string | null
	jobs_warned_at: string | null
}

const day = 86400000
const freeOrg = `o.plan = 'free' AND o.stripe_plan IS NULL
 AND (o.second_agent_standard_gift_expires_at IS NULL OR datetime(o.second_agent_standard_gift_expires_at) <= CURRENT_TIMESTAMP)
 AND (o.referral_standard_credit_expires_at IS NULL OR datetime(o.referral_standard_credit_expires_at) <= CURRENT_TIMESTAMP)
 AND o.suspended_at IS NULL AND o.deleting_at IS NULL AND o.deleted_at IS NULL`

// Check again on the committing write. Daily activity stamps protect the
// entire last active UTC day. A member building another package counts too.
const idle = `p.deleting_at IS NULL AND p.jobs_paused_at IS NULL
 AND EXISTS (SELECT 1 FROM orgs o WHERE o.id=p.user_id AND ${freeOrg})
 AND p.jobs_observed_at <= ?1
 AND (p.output_used_at IS NULL OR julianday(p.output_used_at) <= julianday(?1,'-1 hour'))
 AND NOT EXISTS (SELECT 1 FROM saved_packages s WHERE s.user_id=p.user_id
  AND s.deleted_at IS NULL AND datetime(s.updated_at)>datetime(?1))
 AND NOT EXISTS (SELECT 1 FROM org_memberships m JOIN users u ON u.stable_user_id=m.user_id
  WHERE m.org_id=p.user_id AND m.deleted_at IS NULL AND u.deleted_at IS NULL
  AND date(u.last_active_at)>=date(?1))
 AND NOT EXISTS (SELECT 1 FROM users u WHERE u.personal_org_id=p.user_id
  AND u.deleted_at IS NULL AND date(u.last_active_at)>=date(?1))
 AND NOT EXISTS (SELECT 1 FROM usage_connection_daily c WHERE c.user_id=p.user_id
  AND c.day>=date(?1) AND c.credential_kind IN ('cli','session','api-token','mcp-oauth'))
 AND EXISTS (SELECT 1 FROM enablements e WHERE e.org_id=p.user_id AND e.package_id=p.id AND e.state='on')
 AND NOT EXISTS (SELECT 1 FROM enablements e WHERE e.org_id=p.user_id AND e.package_id=p.id
  AND e.state='on' AND e.enabled_at>?1)`

async function countRunnable(env: Env, row: Candidate, now: string) {
	const { results } =
		await env.APP_DB.prepare(`SELECT trigger_kind,instance_id FROM enablements
 WHERE org_id=? AND package_id=? AND state='on'`)
			.bind(row.user_id, row.id)
			.all<{ trigger_kind: string; instance_id: string }>()
	const crons = new Set(
		results.filter((e) => e.trigger_kind === 'cron').map((e) => e.instance_id),
	)
	const triggers = results.filter((e) => e.trigger_kind !== 'cron').length
	if (!crons.size) return triggers
	const jobs = await jobsData(env).listScopedJobsForUser({
		userId: row.user_id,
		packageId: row.id,
		runnableAt: now,
	})
	return triggers + jobs.filter((job) => crons.has(job.id)).length
}

async function warnOwners(
	env: Env,
	row: Candidate,
	deadline: number,
	eligibility: D1PreparedStatement,
) {
	const config = resolveTransactionalEmailConfig({ env })
	if (!config) return false
	const recipients = await loadOrgOwnerRecipientEmails(env.APP_DB, row.user_id)
	const mail = renderTransactionalEmail({
		appBaseUrl: config.appBaseUrl,
		subject: 'Your Free workspace has unused jobs',
		preheader: 'Keep your scheduled jobs running with one click.',
		heading: 'Scheduled jobs will pause in 3 days',
		body: [
			`We haven't seen anyone use ${row.name} in ${row.slug} for at least 7 days. On Free, Kody pauses unused schedules and triggers to save credits.`,
			'Open Jobs and choose Keep running, or use the package before the pause. If jobs pause, choose Resume jobs there to restart them. Events missed during the pause will not replay.',
		],
		action: {
			label: 'Manage jobs',
			url: new URL(
				routes.orgJobs.href({ orgSlug: row.slug }),
				config.appBaseUrl,
			).href,
		},
		footnote: 'You received this message because you own this workspace.',
	})
	let sent = false
	for (const recipient of recipients) {
		try {
			// An admin may pause while we count jobs or load recipients.
			if (Date.now() >= deadline || !(await eligibility.first())) break
			const result = await sendGatedTransactionalEmail({
				db: env.APP_DB,
				notificationEnv: env,
				config: systemMailConfig(env),
				category: 'essential',
				kind: 'package_owner_notice',
				message: {
					to: recipient.email,
					from: config.fromEmail,
					subject: mail.subject,
					html: mail.html,
					text: mail.text,
				},
			})
			if (result.ok) sent = true
		} catch (error) {
			console.warn('unused-jobs-owner-send-failed', error)
		}
	}
	return sent
}

async function reviewPackage(
	env: Env,
	row: Candidate,
	now: Date,
	deadline: number,
) {
	const db = env.APP_DB
	const stamp = now.toISOString()
	const cutoff = new Date(now.getTime() - 7 * day).toISOString()
	const claim = await db
		.prepare(`UPDATE saved_packages AS p SET jobs_checked_at=?2,
 jobs_observed_at=coalesce(jobs_observed_at,?2)
 WHERE id=?3 AND user_id=?4 AND jobs_checked_at IS ?5 AND deleted_at IS NULL
 RETURNING id`)
		.bind(cutoff, stamp, row.id, row.user_id, row.jobs_checked_at)
		.first()
	if (!claim) return
	const key = [cutoff, row.id, row.user_id, stamp, row.jobs_warned_at]
	const match = `p.id=?2 AND p.user_id=?3 AND p.jobs_checked_at=?4 AND p.jobs_warned_at IS ?5`
	const eligibility = db
		.prepare(
			`SELECT 1 FROM saved_packages p WHERE p.deleted_at IS NULL AND ${match} AND ${idle}`,
		)
		.bind(...key)
	if (!(await eligibility.first())) {
		if (row.jobs_warned_at)
			await db
				.prepare(`UPDATE saved_packages AS p SET jobs_warned_at=NULL,idle_job_count=NULL
 WHERE p.deleted_at IS NULL AND ${match} AND p.jobs_paused_at IS NULL`)
				.bind(...key)
				.run()
		return
	}
	if (
		row.jobs_warned_at &&
		!(Date.parse(row.jobs_warned_at) <= now.getTime() - 3 * day)
	)
		return
	const jobs = await countRunnable(env, row, stamp)
	if (!jobs) return
	if (
		!row.jobs_warned_at &&
		!(await warnOwners(env, row, deadline, eligibility))
	)
		return
	const action = row.jobs_warned_at ? 'paused' : 'warned'
	const update = db
		.prepare(`UPDATE saved_packages AS p SET ${row.jobs_warned_at ? 'jobs_paused_at' : 'jobs_warned_at'}=?6,idle_job_count=?7
 WHERE p.deleted_at IS NULL AND ${match} AND ${idle}`)
		.bind(...key, new Date().toISOString(), jobs)
	await db.batch([update, idleJobsAudit(db, row.user_id, row.id, action, jobs)])
}

export async function observeUnusedJobs(env: Env) {
	if (!isProductionRuntime(env)) return
	const stamp = new Date().toISOString()
	await runD1WithRetry(() =>
		env.APP_DB.prepare(`UPDATE saved_packages SET jobs_observed_at=?
 WHERE jobs_observed_at IS NULL AND deleted_at IS NULL AND id IN (
 SELECT DISTINCT p.id
 FROM enablements e JOIN saved_packages p ON p.id=e.package_id AND p.user_id=e.org_id JOIN orgs o ON o.id=e.org_id
 WHERE e.state='on' AND p.deleted_at IS NULL AND p.deleting_at IS NULL AND p.jobs_paused_at IS NULL AND ${freeOrg}
 AND p.jobs_observed_at IS NULL
 ORDER BY p.id LIMIT 40)`)
			.bind(stamp)
			.run(),
	)
}

export async function reviewUnusedJobs(env: Env) {
	if (!isProductionRuntime(env)) return
	const now = new Date()
	const { results } = await runD1WithRetry(() =>
		env.APP_DB.prepare(`SELECT DISTINCT p.id,p.user_id,p.name,o.slug,p.jobs_warned_at,p.jobs_checked_at
 FROM enablements e JOIN saved_packages p ON p.id=e.package_id AND p.user_id=e.org_id JOIN orgs o ON o.id=e.org_id
 WHERE e.state='on' AND p.deleted_at IS NULL AND p.deleting_at IS NULL AND p.jobs_paused_at IS NULL AND ${freeOrg}
 AND (p.jobs_checked_at IS NULL OR p.jobs_checked_at<=?)
 ORDER BY p.jobs_checked_at,p.id LIMIT 40`)
			.bind(new Date(now.getTime() - day / 2).toISOString())
			.all<Candidate>(),
	)
	// Leave the remaining candidates unclaimed for the next tick if mail stalls.
	const deadline = now.getTime() + 30000
	for (const row of results) {
		if (Date.now() >= deadline) break
		try {
			await reviewPackage(env, row, now, deadline)
		} catch (error) {
			console.warn('unused-package-review-failed', error)
		}
	}
}
