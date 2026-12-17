const { githubDelaysMs, runWithRetry } = require('./release-retry.cjs')

// GitHub can cancel a hosted build because no runner picked it up. Each
// workflow_run completion (including retries) handles just that attempt.
// Never occupy a second runner waiting for the first one to start or finish.
const maxAttempts = 4
const notAcquired = /was not acquired by Runner/

const watches = {
	release: {
		workflowFile: 'desktop-release.yml',
		title: 'Desktop release',
		isLeg: (name) => name.startsWith('Release '),
		failOnRealFailure: true,
		superseded: (newerRun) =>
			`Desktop release run ${newerRun.id} for newer main ${newerRun.head_sha} supersedes this source; it publishes the next version and removes this draft.`,
		noFailedLeg:
			'Every build leg finished but publication failed; see the publish job log.',
		exhausted: (names, attempt) =>
			`${names} got no hosted runner in ${attempt} attempts, so the release stays a draft without those targets.`,
	},
	binaries: {
		workflowFile: 'desktop-binaries.yml',
		title: 'Desktop binaries',
		isLeg: (name) => /^(mac|win|linux) \S+$/.test(name),
		// A re-run keeps its ref, so it would cancel a newer run on that ref
		// (such as a dispatch at the same commit) through the concurrency group.
		sameShaSupersedes: true,
		failOnRealFailure: false,
		superseded: (newerRun) =>
			`Desktop binaries run ${newerRun.id} for newer ${newerRun.head_sha} on the same branch supersedes this one.`,
		noFailedLeg: 'No build leg failed; nothing to re-run.',
		exhausted: (names, attempt) =>
			`${names} got no hosted runner in ${attempt} attempts; re-run Desktop binaries once runners are available.`,
	},
}

function decideRerun({
	attempt,
	jobs,
	annotations,
	newerRun,
	watch = watches.release,
}) {
	if (newerRun) return { action: 'none', reason: watch.superseded(newerRun) }
	const failed = jobs.filter(
		(job) =>
			watch.isLeg(job.name) && !['success', 'skipped'].includes(job.conclusion),
	)
	if (!failed.length)
		return {
			action: watch.failOnRealFailure ? 'fail' : 'none',
			reason: watch.noFailedLeg,
		}
	const real = failed.filter(
		(job) =>
			job.conclusion !== 'cancelled' ||
			job.runner_id ||
			job.steps?.length ||
			!(annotations.get(job.id) ?? []).some((message) =>
				notAcquired.test(message),
			),
	)
	if (real.length)
		return {
			action: watch.failOnRealFailure ? 'fail' : 'none',
			reason: `${real.map((job) => `${job.name} ended ${job.conclusion}`).join(', ')}; only legs no runner picked up are re-run.`,
		}
	const names = failed.map((job) => job.name).join(', ')
	if (attempt >= maxAttempts)
		return { action: 'fail', reason: watch.exhausted(names, attempt) }
	return {
		action: 'rerun',
		reason: `${names} got no hosted runner on attempt ${attempt}; re-running failed jobs.`,
	}
}

function defaultGh(args) {
	return runWithRetry('gh', args, {
		delaysMs: githubDelaysMs,
		// A lost response to a rerun request may already have started the
		// next attempt. Only repeat reads without checking the attempt again.
		attempts: args[0] === 'api' ? undefined : 1,
		echo: false,
		label: `gh ${args.slice(0, 2).join(' ')}`,
	}).result.stdout
}

function watchRelease({
	repo,
	runId,
	attempt,
	watch = watches.release,
	gh = defaultGh,
	log = (line) => process.stdout.write(`${line}\n`),
}) {
	if (!Number.isSafeInteger(attempt) || attempt < 1)
		throw new Error('Expected a positive WATCHED_ATTEMPT.')
	const api = (path) => JSON.parse(gh(['api', `repos/${repo}/${path}`]))
	const getRun = () => api(`actions/runs/${runId}`)
	const isCurrent = (run) =>
		run.status === 'completed' &&
		run.run_attempt === attempt &&
		['cancelled', 'failure'].includes(run.conclusion)
	const run = getRun()
	if (!isCurrent(run)) return { action: 'none', attempt }

	const { jobs } = api(
		`actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`,
	)
	const annotations = new Map()
	for (const job of jobs) {
		if (!watch.isLeg(job.name) || job.conclusion !== 'cancelled') continue
		const messages = api(`check-runs/${job.id}/annotations`).map(
			(annotation) => annotation.message,
		)
		annotations.set(job.id, messages)
	}
	const branch = encodeURIComponent(run.head_branch ?? 'main')
	const newerRun = api(
		`actions/workflows/${watch.workflowFile}/runs?branch=${branch}&per_page=20`,
	).workflow_runs.find(
		(other) =>
			other.id !== run.id &&
			other.head_repository?.full_name === run.head_repository?.full_name &&
			(watch.sameShaSupersedes || other.head_sha !== run.head_sha) &&
			Date.parse(other.created_at) > Date.parse(run.created_at),
	)
	const decision = decideRerun({ attempt, jobs, annotations, newerRun, watch })
	if (decision.action === 'fail') throw new Error(decision.reason)
	if (decision.action === 'rerun') {
		// An operator may have already requested a retry during inspection.
		if (!isCurrent(getRun())) return { action: 'none', attempt }
		log(`::warning title=${watch.title} runner shortage::${decision.reason}`)
		gh(['run', 'rerun', String(runId), '--failed', '--repo', repo])
	} else {
		log(decision.reason)
	}
	return { action: decision.action, attempt }
}

module.exports = { decideRerun, maxAttempts, watchRelease, watches }

if (require.main === module) {
	const watch = watches[process.env.WATCH_KIND ?? 'release']
	try {
		if (!watch) throw new Error(`Unknown WATCH_KIND ${process.env.WATCH_KIND}.`)
		watchRelease({
			repo: process.env.GITHUB_REPOSITORY,
			runId: process.env.WATCHED_RUN_ID,
			attempt: Number(process.env.WATCHED_ATTEMPT),
			watch,
		})
	} catch (error) {
		console.log(
			`::error title=${watch?.title ?? 'Desktop'} incomplete::${error.message}`,
		)
		process.exitCode = 1
	}
}
