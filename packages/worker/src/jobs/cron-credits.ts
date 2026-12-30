import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import type { JobRow } from '@kody-internal/shared/jobs/repo.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { isProductionRuntime } from '#app/deployment-env.ts'
import { usageCreditNanos } from '#universal/tracked-pricing.ts'
import { readCreditWallet } from '#worker/billing/credit-wallet.ts'
import {
	monthlyCreditCapNanos,
	nanosPerCent,
	nanosPerMicro,
	type TrackedSnapshot,
} from '#worker/billing/tracked-counter.ts'
import { readTrackedUsage } from '#worker/billing/tracked-usage.ts'
import { readUsageControls } from '#worker/billing/usage-payments.ts'
import { jobsData } from './jobs-data.ts'
import {
	computeNextRunAt,
	estimateScheduleMinIntervalMs,
	projectedJobRuns,
} from './schedule.ts'

const hour = 3_600_000
const day = 24 * hour

export async function readCronFunding(env: Env, orgId: OwnerId, now: Date) {
	if (!isProductionRuntime(env)) return null
	const wallet = await readCreditWallet(env.APP_DB, orgId)
	const hourly =
		wallet.balanceMicroUsd <= 0 &&
		!(await readUsageControls(env, orgId, now)).enabled
	return { hourly, balanceMicroUsd: wallet.balanceMicroUsd }
}

// Consume skipped occurrences, retaining the phase of the configured schedule.
// Waking at its normal next slot lets a refill take effect without a settings edit.
export function throttleNextRun(
	row: Pick<JobRow, 'scheduled_start_ms' | 'record' | 'claimed_scheduled_for'>,
	now: Date,
) {
	const last = row.scheduled_start_ms ?? Date.parse(row.record.lastRunAt ?? '')
	if (!(last > now.getTime() - hour)) return null
	const { schedule, timezone } = row.record
	if (schedule.type === 'interval') {
		const interval = estimateScheduleMinIntervalMs({ schedule })!
		const slot = Date.parse(row.claimed_scheduled_for ?? row.record.nextRunAt)
		return new Date(
			slot + (Math.floor((now.getTime() - slot) / interval) + 1) * interval,
		).toISOString()
	}
	return computeNextRunAt({ schedule, timezone, from: now })
}

export function remainingCronCredits(
	snapshot: TrackedSnapshot,
	balanceMicroUsd: number,
) {
	const allowance = Math.max(
		0,
		snapshot.allowanceCents * nanosPerCent - snapshot.covered,
	)
	// The meter already reserves unposted wallet debits, including last month's.
	const wallet = (snapshot.prepaidMicroUsd ?? balanceMicroUsd) * nanosPerMicro
	const cap =
		monthlyCreditCapNanos - snapshot.cost - (snapshot.legacyDebitNanos ?? 0)
	return Math.max(0, Math.min(allowance + wallet, cap))
}

type UsageSample = {
	package_id: string
	cpu: number
	reads: number
	workerDays: number
	days: number
}
export function projectedCronSpend(runs: number, sample?: UsageSample) {
	if (!runs) return 0
	const runCost = usageCreditNanos({
		eventType: 'run_created',
		eventCount: runs,
	})
	if (!sample) return runCost
	const cpu = usageCreditNanos({
		eventType: 'dynamic_worker_cpu',
		surface: 'sandbox',
		cpuMs: sample.cpu,
	})
	const reads = usageCreditNanos({
		eventType: 'durable_object_rows_read',
		eventCount: sample.reads,
	})
	const workerDays =
		usageCreditNanos({ eventType: 'dynamic_worker_day' }) * sample.workerDays
	return runCost + Math.round((cpu + reads + workerDays) / sample.days)
}

export async function cronRunoutAlert(
	env: Env,
	orgId: OwnerId,
	now: Date,
	surface: 'usage' | 'waiting',
) {
	if (!isProductionRuntime(env)) return false
	try {
		const { results } =
			await env.APP_DB.prepare(`SELECT DISTINCT e.instance_id,e.package_id FROM enablements e
 JOIN saved_packages p ON p.id=e.package_id AND p.user_id=e.org_id
 WHERE e.org_id=? AND e.state='on' AND e.trigger_kind='cron' AND p.deleted_at IS NULL AND p.deleting_at IS NULL AND p.jobs_paused_at IS NULL`)
				.bind(orgId)
				.all<{ instance_id: string; package_id: string }>()
		if (!results.length) return false
		const funding = await readCronFunding(env, orgId, now)
		if (!funding) return false
		const snapshot = await readTrackedUsage(env, orgId, utcMonthKey(now))
		const remaining = remainingCronCredits(snapshot, funding.balanceMicroUsd)
		if (!remaining) return false
		const packageIds = new Map(
			results.map((row) => [row.instance_id, row.package_id]),
		)
		const rows = await jobsData(env).listScopedJobsForUser({
			userId: orgId,
			runnableAt: now.toISOString(),
			visibleJobIds: [...packageIds.keys()],
		})
		const runs = new Map<string, number>()
		for (const { record } of rows) {
			const packageId = packageIds.get(record.id)
			if (!packageId) continue
			const count = projectedJobRuns(
				record,
				now.getTime(),
				now.getTime() + day,
				funding.hourly,
			)
			if (count) runs.set(packageId, (runs.get(packageId) ?? 0) + count)
		}
		if (!runs.size) return false
		const { results: samples } =
			await env.APP_DB.prepare(`SELECT package_id,COUNT(DISTINCT day) days,
 SUM(CASE WHEN meter='unique_worker_days' THEN units ELSE 0 END) workerDays,
 SUM(CASE WHEN meter='customer_code_cpu_ms' THEN units ELSE 0 END) cpu,
 SUM(CASE WHEN meter='durable_object_rows_read' THEN units ELSE 0 END) reads
 FROM usage_attribution_daily WHERE user_id=?1 AND day>=date(?2,'-7 days') AND day<date(?2)
 AND automation_source='schedule' AND package_id IN (SELECT value FROM json_each(?3))
 GROUP BY package_id`)
				.bind(orgId, now.toISOString(), JSON.stringify([...runs.keys()]))
				.all<UsageSample>()
		const history = new Map(
			samples.map((sample) => [sample.package_id, sample]),
		)
		let spend = 0
		for (const [id, count] of runs)
			spend += projectedCronSpend(count, history.get(id))
		if (spend < remaining) return false
		console.info('cron-credit-alert', { orgId, surface })
		return true
	} catch (error) {
		console.warn('cron-credit-forecast-unavailable', error)
		return false
	}
}
