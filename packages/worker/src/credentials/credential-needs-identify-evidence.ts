// soft-delete-read-filter: opt-out (site-admin diagnostic must see package tombstones)
import { packageIdFromJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { runLogRpc } from '#worker/run-records/service.ts'

type Identity = { ownerId: string; packageId: string }
type SavedPackageRow = {
	id: string
	user_id: string
	source_id: string
	name: string
	owner_handle: string | null
	deleted_at: string | null
	has_app: number
	is_internet_visible: number
}

const packageEvidence = (row: SavedPackageRow) => ({
	packageId: row.id,
	ownerOrgId: row.user_id,
	ownerHandle: row.owner_handle,
	sourceId: row.source_id,
	name: row.name,
	deleted: row.deleted_at !== null,
	deletedAt: row.deleted_at,
	hasApp: Boolean(row.has_app),
	internetVisibleApp: Boolean(row.has_app && row.is_internet_visible),
})

type RunCount = {
	count: number | null
	status: 'retained_records' | 'unavailable'
}
const unavailable: RunCount = { count: null, status: 'unavailable' }

async function readUsage(input: {
	env: Env
	ownerIds: Array<string>
	sourceId: string
	commit: string
	since: string
	until: string
}) {
	const counts = { jobRuns: 0, appRequests: 0 }
	let complete = Boolean(input.env.RUN_LOG)
	if (complete) {
		try {
			for (const ownerId of input.ownerIds) {
				const userId = ownerIdFromStored(ownerId)
				const result = await withDeadline(
					{
						label: 'run_log.count_retained_package_version_runs',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						runLogRpc({
							env: input.env,
							userId,
						}).countRetainedPackageVersionRuns({
							sourceId: input.sourceId,
							commit: input.commit,
							since: input.since,
							until: input.until,
						}),
				)
				counts.jobRuns += result.jobRuns
				counts.appRequests += result.appRequests
			}
		} catch {
			reportHandledError(
				'credential-needs-identify-usage',
				'Run history unavailable',
			)
			complete = false
		}
	}
	const count = (value: number): RunCount =>
		complete ? { count: value, status: 'retained_records' } : unavailable
	return {
		since: input.since,
		until: input.until,
		executes: unavailable,
		jobRuns: count(counts.jobRuns),
		appRequests: count(counts.appRequests),
	}
}

export function createCredentialNeedsEvidenceReader(
	env: Env,
	now = new Date(),
) {
	const until = now.toISOString()
	const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString()
	const jobs = new Map<
		string,
		ReturnType<ReturnType<typeof jobsData>['listJobsForUser']>
	>()
	function readJobs(ownerId: string) {
		const previous = jobs.get(ownerId)
		if (previous) return previous
		const result = jobsData(env).listJobsForUser({
			userId: ownerId,
		})
		jobs.set(ownerId, result)
		return result
	}
	return async (input: Identity & { sourceId: string; commit: string }) => {
		const [packages, org] = await Promise.all([
			env.APP_DB.prepare(
				`SELECT p.id, p.user_id, p.source_id, p.name, p.deleted_at,
					p.has_app, p.is_internet_visible, o.slug AS owner_handle
				FROM saved_packages p LEFT JOIN orgs o ON o.id = p.user_id
				WHERE p.id = ? OR p.source_id = ?`,
			)
				.bind(input.packageId, input.sourceId)
				.all<SavedPackageRow>(),
			env.APP_DB.prepare('SELECT slug FROM orgs WHERE id = ?')
				.bind(input.ownerId)
				.first<{ slug: string }>(),
		])
		const byEntityId = packages.results.find(
			(row) => row.id === input.packageId,
		)
		const bySourceId = packages.results.find(
			(row) => row.source_id === input.sourceId,
		)
		const { ownerId, packageId } = input
		const identities = new Map([
			[JSON.stringify([ownerId, packageId]), { ownerId, packageId }],
		])
		for (const row of packages.results) {
			const identity = { ownerId: row.user_id, packageId: row.id }
			identities.set(
				JSON.stringify([identity.ownerId, identity.packageId]),
				identity,
			)
		}
		const targets = [...identities.values()]
		const ownerIds = [...new Set(targets.map((x) => x.ownerId))]
		const enabledJobs = (
			await Promise.all(
				ownerIds.map(async (ownerId) => {
					const ids = new Set(
						targets
							.filter((x) => x.ownerId === ownerId)
							.map((x) => x.packageId),
					)
					return (await readJobs(ownerId))
						.filter(
							({ record }) =>
								record.sourceId === input.sourceId ||
								ids.has(packageIdFromJobId(record.id) ?? ''),
						)
						.map(({ record }) => ({
							ownerId,
							jobId: record.id,
							enabled: record.enabled,
						}))
				}),
			)
		).flat()
		const [activation, usage30Days] = await Promise.all([
			env.APP_DB.prepare(
				`WITH targets AS MATERIALIZED (
					SELECT json_extract(value, '$.ownerId') AS owner_id,
						json_extract(value, '$.packageId') AS package_id FROM json_each(?)
				), jobs AS MATERIALIZED (
					SELECT json_extract(value, '$.ownerId') AS owner_id,
						json_extract(value, '$.jobId') AS job_id FROM json_each(?)
				)
				SELECT
					(SELECT COUNT(*) FROM enablements e WHERE e.state = 'on' AND (
						(e.org_id, e.package_id) IN (SELECT owner_id, package_id FROM targets)
						OR (e.trigger_kind = 'cron' AND
							(e.org_id, e.instance_id) IN (SELECT owner_id, job_id FROM jobs))
					)) AS enabled_triggers,
					(SELECT COUNT(*) FROM webhook_endpoints w WHERE w.deleted_at IS NULL
						AND (w.user_id, w.package_id) IN (SELECT owner_id, package_id FROM targets)
					) AS webhooks`,
			)
				.bind(JSON.stringify(targets), JSON.stringify(enabledJobs))
				.first<{ enabled_triggers: number; webhooks: number }>(),
			readUsage({
				env,
				ownerIds,
				sourceId: input.sourceId,
				commit: input.commit,
				since,
				until,
			}),
		])
		return {
			ownerHandle: org?.slug ?? null,
			savedPackageByEntityId: byEntityId ? packageEvidence(byEntityId) : null,
			savedPackageBySourceId: bySourceId ? packageEvidence(bySourceId) : null,
			enabledJobs: enabledJobs.filter((job) => job.enabled).length,
			enabledTriggers: activation?.enabled_triggers ?? 0,
			webhooks: activation?.webhooks ?? 0,
			usage30Days,
		}
	}
}
