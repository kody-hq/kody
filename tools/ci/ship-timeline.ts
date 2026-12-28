import { github, repository } from './ship-readiness.ts'
import type { ShipEvent as Event } from './ship-store.ts'

// Find the first completion of each required target. Site, API and Worker
// versions can advance separately between the merge and the direct check.
function completedRelease(
	events: ReadonlyArray<Event>,
	live: Event,
	original?: string,
) {
	const commit = original ?? live.commit
	const required: Array<Event | undefined> = []
	if (live.target !== 'api' && live.target !== 'workers')
		required.push(
			events.find(
				(e) =>
					e.kind === 'released' &&
					e.commit === commit &&
					!e.apiCommit &&
					!e.workerCheckpoint,
			),
		)
	if (live.target === 'api' || live.apiCommit) {
		const apiCommit = original ?? live.apiCommit ?? live.commit
		// On a combined deploy the API runs after the site. A previous
		// independent API release of that SHA cannot complete this run.
		const combined = live.apiCommit && commit === apiCommit
		required.push(
			events.find(
				(e) =>
					(e.kind === 'api-released' && e.commit === apiCommit) ||
					(!combined && e.kind === 'released' && e.apiCommit === apiCommit),
			),
		)
	}
	if (live.target === 'workers' || live.workerCheckpoint) {
		const checkpoint = original ?? live.workerCheckpoint ?? live.commit
		required.push(
			events.find(
				(e) => e.kind !== 'live' && e.workerCheckpoint === checkpoint,
			),
		)
	}
	let last: Event | undefined
	for (const event of required) {
		if (!event) return undefined
		if (!last || Date.parse(event.at) > Date.parse(last.at)) last = event
	}
	return last
}

function firstDeployment(events: ReadonlyArray<Event>) {
	const first = events.find(
		(e) => e.kind === 'released' || e.kind === 'api-released',
	)
	if (!first) return
	// Until the live check identifies the targets, count a dependent API job
	// only within the first deployment attempt.
	return (
		events.find(
			(e) =>
				e.kind === 'api-released' &&
				e.run === first.run &&
				e.attempt === first.attempt &&
				e.commit === first.commit,
		) ?? first
	)
}

export function summarizeTrip(events: ReadonlyArray<Event>, now = Date.now()) {
	const first = (kind: string) => events.find((e) => e.kind === kind)
	const last = (kind: string) => events.findLast((e) => e.kind === kind)
	const request = first('request')
	const merge = first('merged')
	const live = first('live')
	const observed = live
		? events.filter((e) => Date.parse(e.at) <= Date.parse(live.at))
		: events
	const serving = live && completedRelease(observed, live)
	// A later verification may see days of unrelated releases. Keep the first
	// complete deploy of the PR, even when a newer build is now serving it.
	const mergeCommit = merge?.commit ?? live?.mergeCommit
	const productionEnd = live
		? (completedRelease(observed, live, mergeCommit) ?? serving)
		: firstDeployment(
				events.filter((e) => !mergeCommit || e.commit === mergeCommit),
			)
	const ready = events.findLast(
		(e) =>
			['ready', 'blocked', 'checking'].includes(e.kind) &&
			request &&
			Date.parse(e.at) <= Date.parse(request.at),
	)
	const elapsed = (from: Event | undefined, to: Event | undefined) =>
		from && to && Date.parse(to.at) >= Date.parse(from.at)
			? Date.parse(to.at) - Date.parse(from.at)
			: null
	const duration = elapsed(request, live)
	const intervals = (begin: string, end: string) => {
		let opened: Event | undefined
		let total: number | null = null
		for (const event of events) {
			if (event.kind === begin) opened ??= event
			if (event.kind !== end || !opened) continue
			total = (total ?? 0) + (elapsed(opened, event) ?? 0)
			opened = undefined
		}
		return opened ? null : total
	}
	const usage = events.filter(
		(e) => e.kind === 'ci-finished' && e.runnerMs !== undefined,
	)
	const main = last('main-finished')
	const onTime = duration !== null && duration >= 0 && duration <= 600_000
	return {
		requestedAt: request?.at,
		prepared:
			ready?.kind === 'ready' && !!merge?.tree && ready.tree === merge.tree,
		requestToLiveMs: duration,
		onTime,
		localMs: elapsed(first('local-started'), last('local-passed')),
		firstCheckMs: elapsed(first('ci-created'), first('ci-finished')),
		firstCheckWaitMs: elapsed(first('ci-created'), first('ci-started')),
		finalCheckMs: elapsed(last('ci-created'), last('ci-finished')),
		checkSpanMs: elapsed(first('ci-created'), last('ci-finished')),
		prRunnerMs: usage.length
			? usage.reduce((total, e) => total + e.runnerMs!, 0)
			: null,
		mainMs: elapsed(merge, main),
		mainActiveMs: main?.activeMs ?? null,
		mainUnoccupiedMs: main?.unoccupiedMs ?? null,
		mainReused: main?.reused ?? null,
		pageCheckMs: elapsed(serving, live),
		notificationMs: elapsed(live, first('notified')),
		mainWaitMs: elapsed(merge, first('main-started')),
		deployQueueMs: elapsed(first('deploy-created'), first('deploy-started')),
		productionMs: elapsed(first('deploy-started'), productionEnd),
		approvalMs: intervals('review-requested', 'approved'),
		repairMs: intervals('repair-started', 'repair-finished'),
		checkMain:
			!!merge && !first('main-created') && now - Date.parse(merge.at) >= 60_000,
		events,
	}
}

type Pull = {
	number: number
	head: { sha: string; ref: string; repo: { full_name: string } | null }
	created_at: string
	base: { ref: string }
	merged_at: string | null
	merge_commit_sha: string | null
}
type Run = {
	id: number
	run_attempt?: number
	head_sha: string
	head_branch: string
	head_repository: { full_name: string } | null
	event: string
	created_at: string
	run_started_at: string | null
	updated_at: string
	status: string
	conclusion: string | null
	display_title: string
	pull_requests: Array<{ number: number }>
}
type Runs = { workflow_runs: Array<Run> }
type Job = {
	conclusion?: string | null
	started_at: string | null
	completed_at: string | null
	steps: Array<{
		name: string
		started_at: string | null
		completed_at: string | null
		conclusion: string | null
	}>
}

// Sum runner time, but take the union of overlapping jobs for elapsed time.
// Unoccupied time also includes scheduling and workflow overhead.
export function jobTiming(
	jobs: ReadonlyArray<Job>,
	created: string,
	completed: string,
) {
	const start = Date.parse(created),
		end = Date.parse(completed)
	const windows = jobs
		.flatMap((job) =>
			job.conclusion !== 'skipped' && job.started_at && job.completed_at
				? [
						{
							start: Date.parse(job.started_at),
							end: Date.parse(job.completed_at),
						},
					]
				: [],
		)
		.sort((a, b) => a.start - b.start)
	if (!windows.length || !(end >= start)) return undefined
	let runnerMs = 0,
		activeMs = 0,
		cursor = start
	for (const job of windows) {
		if (!(job.end >= job.start)) return undefined
		runnerMs += job.end - job.start
		activeMs += Math.max(
			0,
			Math.min(end, job.end) - Math.max(cursor, job.start),
		)
		cursor = Math.max(cursor, job.end)
	}
	const reused = jobs.some((job) =>
		job.steps.some(
			(step) =>
				step.name === '🌳 Reused exact-tree verification' &&
				step.conclusion === 'success',
		),
	)
	return { runnerMs, activeMs, unoccupiedMs: end - start - activeMs, reused }
}

export async function pullDetails(pr: number) {
	const result = await github<Pull & { changed_files: number }>(
		`/repos/${repository}/pulls/${pr}`,
	)
	if (result.number !== pr || result.base.ref !== 'main')
		throw new Error('Expected a Kody PR targeting main.')
	return result
}

const prefix = `/repos/${repository}/actions`

// GitHub's run list contains only the latest attempt. Reconstruct the
// ones missed during a restart so a rerun cannot hide its earlier cost.
async function* attempts(
	phase: string,
	latest: Run,
	previous: ReadonlyArray<Event>,
	api: typeof github,
) {
	for (let i = 1; i < (latest.run_attempt ?? 1); i++) {
		if (
			previous.some(
				(e) =>
					e.kind === phase + '-finished' &&
					e.run === latest.id &&
					e.attempt === i,
			)
		)
			continue
		const older = await api<Run>(`${prefix}/runs/${latest.id}/attempts/${i}`)
		if (
			older.id !== latest.id ||
			older.run_attempt !== i ||
			older.head_sha !== latest.head_sha
		)
			throw new Error('Inconsistent workflow attempt.')
		yield older
	}
	yield latest
}

const created = (run: Run) =>
	(run.run_attempt ?? 1) > 1 && run.run_started_at
		? run.run_started_at
		: run.created_at

export async function collectEvents(
	pr: Pull,
	record: (event: Event) => void,
	api = github,
	previous: ReadonlyArray<Event> = [],
) {
	const common = { pr: pr.number }
	const validate = prefix + '/workflows/validate.yml/runs?'
	const observe = async (phase: string, latest: Run) => {
		for await (const run of attempts(phase, latest, previous, api)) {
			const details = {
				...common,
				run: run.id,
				attempt: run.run_attempt,
				commit: run.head_sha,
			}
			record({ ...details, kind: phase + '-created', at: created(run) })
			if (run.run_started_at)
				record({ ...details, kind: phase + '-started', at: run.run_started_at })
			if (run.status === 'completed' && run.conclusion) {
				const kind = phase + '-finished'
				if (
					previous.some(
						(e) =>
							e.kind === kind &&
							e.run === run.id &&
							e.attempt === run.run_attempt &&
							e.outcome === run.conclusion,
					)
				)
					continue
				const attempt = run.run_attempt ?? 1
				const path =
					prefix +
					'/runs/' +
					run.id +
					'/attempts/' +
					attempt +
					'/jobs?per_page=100'
				const { jobs, total_count } = await api<{
					jobs: Array<Job>
					total_count?: number
				}>(path)
				if (total_count !== undefined && total_count > jobs.length)
					throw new Error('Incomplete job timings.')
				record({
					...details,
					...jobTiming(jobs, created(run), run.updated_at),
					kind,
					outcome: run.conclusion,
					at: run.updated_at,
				})
			}
		}
	}
	const { workflow_runs: checks } = await api<Runs>(
		validate +
			'event=pull_request&per_page=100&branch=' +
			encodeURIComponent(pr.head.ref),
	)
	for (const run of checks) {
		// GitHub drops the PR link when its branch is deleted. Reconstruct
		// timing only from the same repository, branch and PR lifetime.
		const inWindow =
			Date.parse(run.created_at) >= Date.parse(pr.created_at) &&
			(!pr.merged_at || Date.parse(run.created_at) <= Date.parse(pr.merged_at))
		const historical =
			!run.pull_requests.length &&
			inWindow &&
			run.head_branch === pr.head.ref &&
			pr.head.repo?.full_name === repository &&
			run.head_repository?.full_name === repository
		if (
			run.event === 'pull_request' &&
			(run.pull_requests.some((item) => item.number === pr.number) ||
				historical)
		)
			await observe('ci', run)
	}
	const sha = pr.merge_commit_sha
	if (!pr.merged_at || !sha) return
	const { tree } = await api<{ tree: { sha: string } }>(
		`/repos/${repository}/git/commits/${sha}`,
	)
	record({
		...common,
		kind: 'merged',
		at: pr.merged_at,
		commit: sha,
		tree: tree.sha,
	})
	const { workflow_runs: main } = await api<Runs>(
		validate + 'branch=main&head_sha=' + sha,
	)
	for (const run of main)
		if (
			run.head_sha === sha &&
			['push', 'workflow_dispatch'].includes(run.event)
		)
			await observe('main', run)
	await collectDeployEvents(pr, record, previous, api)
}

function productionCommit(run: Run) {
	// An automatic run can start on a newer main. Its title identifies
	// the Validate commit. A manual run deploys its own SHA and mode.
	if (run.event === 'workflow_run')
		return /^🚀 Deploy ([0-9a-f]{40})$/.exec(run.display_title)?.[1]
	if (
		run.event === 'workflow_dispatch' &&
		run.display_title === '🚀 Deploy ' + run.head_sha + ' (production)'
	)
		return run.head_sha
}

// A manual redeploy or a rerun can serve the same commit even if its own
// OpenAPI check failed. The Worker checkpoint alone can't distinguish them.
export async function confirmApiDeployment(
	commit: string,
	deployment: string | undefined,
	api = github,
) {
	if (!deployment || !/^[1-9]\d*\.[1-9]\d*$/.test(deployment))
		throw new Error('API health did not identify a production Deploy attempt.')
	const [id, attempt] = deployment.split('.')
	const path = `${prefix}/runs/${id}/attempts/${attempt}`
	type ApiJob = Job & { run_id: number; run_attempt: number }
	const [run, { jobs }] = await Promise.all([
		api<Run & { path: string }>(path),
		api<{ jobs: Array<ApiJob> }>(path + '/jobs?per_page=100'),
	])
	if (
		run.path !== '.github/workflows/deploy.yml' ||
		run.head_branch !== 'main' ||
		run.head_repository?.full_name !== repository ||
		`${run.id}.${run.run_attempt}` !== deployment ||
		productionCommit(run) !== commit ||
		!jobs.some(
			(job) =>
				job.run_id === run.id &&
				job.run_attempt === run.run_attempt &&
				job.conclusion === 'success' &&
				['☁️ Deploy API worker', '🩺 Healthcheck (API worker)'].every((name) =>
					job.steps.some(
						(step) => step.name === name && step.conclusion === 'success',
					),
				),
		)
	)
		throw new Error(
			'The serving API deployment has no successful production deploy and health check for this attempt.',
		)
}

async function* productionRuns(mergedAt: string, api: typeof github) {
	const url =
		prefix +
		'/workflows/deploy.yml/runs?branch=main&per_page=100&created=' +
		encodeURIComponent('>=' + mergedAt)
	for (let page = 1; ; page++) {
		const { workflow_runs } = await api<Runs>(
			page === 1 ? url : url + '&page=' + page,
		)
		yield* workflow_runs
		if (workflow_runs.length < 100) return
	}
}

export async function collectDeployEvents(
	pr: Pick<Pull, 'number' | 'merged_at' | 'merge_commit_sha'> & {
		servingCommits?: ReadonlyArray<string>
	},
	record: (event: Event) => void,
	previous: ReadonlyArray<Event>,
	api = github,
) {
	if (!pr.merged_at || !pr.merge_commit_sha) return
	const commits = new Set([pr.merge_commit_sha, ...(pr.servingCommits ?? [])])
	for (const event of previous) {
		if (event.kind !== 'live') continue
		if (event.commit) commits.add(event.commit)
		if (event.apiCommit) commits.add(event.apiCommit)
		if (event.workerCheckpoint) commits.add(event.workerCheckpoint)
	}
	for await (const latest of productionRuns(pr.merged_at, api)) {
		const sha = productionCommit(latest)
		if (!sha || !commits.has(sha)) continue
		for await (const run of attempts('deploy', latest, previous, api)) {
			const details = {
				pr: pr.number,
				run: run.id,
				attempt: run.run_attempt,
				commit: sha,
			}
			record({ ...details, kind: 'deploy-created', at: created(run) })
			const { jobs } = await api<{ jobs: Array<Job> }>(
				`${prefix}/runs/${run.id}/attempts/${run.run_attempt ?? 1}/jobs?per_page=100`,
			)
			const productRelease = 'Record successful production Worker tuple'
			const milestones: Record<string, string> = {
				'Deploy and probe the isolated candidate': 'candidate',
				'☁️ Release tested Worker bundles': 'promoted',
				[productRelease]: 'released',
			}
			for (const job of jobs) {
				if (!job.steps.some((step) => Object.hasOwn(milestones, step.name)))
					continue
				if (job.started_at)
					record({ ...details, kind: 'deploy-started', at: job.started_at })
				for (const step of job.steps) {
					if (
						!Object.hasOwn(milestones, step.name) ||
						!step.completed_at ||
						step.conclusion === 'skipped'
					)
						continue
					const result = step.conclusion ?? 'unknown'
					record({
						...details,
						kind:
							result === 'success'
								? milestones[step.name]!
								: milestones[step.name] + '-failed',
						outcome: result,
						at: step.completed_at,
					})
				}
			}
			// A product tuple can precede a dependent API deploy. Keep the
			// checkpoint from this attempt so mixed requests use the later time.
			const steps = jobs.flatMap((job) => job.steps)
			const step = (name: string) => steps.find((s) => s.name === name)
			const product = step(productRelease)?.conclusion
			const checkpoint = step('Advance checkpoint')
			const apiHealth = step('🩺 Healthcheck (API worker)')?.conclusion
			const worker = ['jobs', 'highlight', 'push queue'].some(
				(worker) =>
					step(`🩺 Healthcheck (${worker} worker)`)?.conclusion === 'success',
			)
			if (
				(product === 'skipped' || product === 'success') &&
				checkpoint?.conclusion === 'success' &&
				checkpoint.completed_at
			) {
				// A checkpoint can advance even when no affected Worker ran.
				// Keep its timestamp separate from the product release.
				let kind = 'worker-checkpoint'
				if (
					product === 'skipped' &&
					(apiHealth === 'success' ||
						(worker && (!apiHealth || apiHealth === 'skipped')))
				)
					kind = 'released'
				else if (apiHealth === 'success') kind = 'api-released'
				record({
					...details,
					kind,
					workerCheckpoint: sha,
					apiCommit: apiHealth === 'success' ? sha : undefined,
					outcome: 'success',
					at: checkpoint.completed_at,
				})
			}
			if (run.status === 'completed' && run.conclusion)
				record({
					...details,
					kind: 'deploy-finished',
					outcome: run.conclusion,
					at: run.updated_at,
				})
		}
	}
}
