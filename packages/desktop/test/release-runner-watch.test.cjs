const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
	decideRerun,
	maxAttempts,
	watchRelease,
	watches,
} = require('../scripts/release-runner-watch.cjs')

const repo = 'kody-hq/kody'
const noRunner = [
	'The job was not acquired by Runner of type hosted even after multiple attempts',
]
const job = (id, name, conclusion) => ({ id, name, conclusion })
const starvedArm = [
	job(1, 'credentials', 'success'),
	job(2, 'Release mac arm64', 'cancelled'),
	job(3, 'Release mac x64', 'success'),
	job(4, 'publish', 'failure'),
]

test('re-runs while the only failed legs never got a runner', () => {
	const decision = decideRerun({
		attempt: 1,
		jobs: starvedArm,
		annotations: new Map([[2, noRunner]]),
	})
	assert.equal(decision.action, 'rerun')
	assert.match(decision.reason, /Release mac arm64 got no hosted runner/)
})

test('a leg that ran and failed is reported, not re-run', () => {
	for (const [conclusion, annotations] of [
		['failure', new Map()],
		['cancelled', new Map([[2, ['The operation was canceled.']]])],
	]) {
		const decision = decideRerun({
			attempt: 1,
			jobs: [job(2, 'Release mac arm64', conclusion)],
			annotations,
		})
		assert.equal(decision.action, 'fail')
		assert.equal(
			decision.reason,
			`Release mac arm64 ended ${conclusion}; only legs no runner picked up are re-run.`,
		)
	}
})

test('a runner shortage message cannot mask a job that actually started', () => {
	for (const evidence of [{ runner_id: 42 }, { steps: [{ name: 'Build' }] }]) {
		const decision = decideRerun({
			attempt: 1,
			jobs: [{ ...starvedArm[1], ...evidence }],
			annotations: new Map([[2, noRunner]]),
		})
		assert.equal(decision.action, 'fail')
	}
})

test('a publish failure after every leg built is reported, not re-run', () => {
	const decision = decideRerun({
		attempt: 1,
		jobs: [job(3, 'Release mac x64', 'success'), job(4, 'publish', 'failure')],
		annotations: new Map(),
	})
	assert.equal(decision.action, 'fail')
})

test('stops naming the starved target once attempts run out', () => {
	const decision = decideRerun({
		attempt: maxAttempts,
		jobs: starvedArm,
		annotations: new Map([[2, noRunner]]),
	})
	assert.equal(decision.action, 'fail')
	assert.equal(
		decision.reason,
		`Release mac arm64 got no hosted runner in ${maxAttempts} attempts, so the release stays a draft without those targets.`,
	)
})

test('a newer main release run supersedes the starved one', () => {
	const decision = decideRerun({
		attempt: 1,
		jobs: starvedArm,
		annotations: new Map([[2, noRunner]]),
		newerRun: { id: 9, head_sha: 'b'.repeat(40) },
	})
	assert.equal(decision.action, 'none')
})

function fakeGitHub({
	status = 'completed',
	conclusion = 'failure',
	onInspect,
} = {}) {
	const run = {
		id: 5,
		head_sha: 'a'.repeat(40),
		head_branch: 'feature/x',
		head_repository: { full_name: repo },
		created_at: '2026-11-13T18:45:32Z',
		status,
		run_attempt: 1,
		conclusion,
	}
	const reruns = []
	const newer = []
	const handle = (attempt, watch = watches.release) =>
		watchRelease({
			repo,
			runId: run.id,
			attempt,
			watch,
			log: () => {},
			gh(args) {
				const path = args[1]
				if (args[0] === 'run' && path === 'rerun') {
					reruns.push(args.join(' '))
					run.run_attempt++
					return ''
				}
				if (path === `repos/${repo}/actions/runs/5`) return JSON.stringify(run)
				if (
					path ===
					`repos/${repo}/actions/runs/5/attempts/${attempt}/jobs?per_page=100`
				)
					return JSON.stringify({
						jobs: watch === watches.release ? starvedArm : starvedBinaries,
					})
				if (path.startsWith(`repos/${repo}/check-runs/`)) {
					onInspect?.(run)
					return JSON.stringify(noRunner.map((message) => ({ message })))
				}
				if (
					path ===
					`repos/${repo}/actions/workflows/${watch.workflowFile}/runs?branch=feature%2Fx&per_page=20`
				)
					return JSON.stringify({ workflow_runs: [run, ...newer] })
				throw new Error(`unexpected gh ${args.join(' ')}`)
			},
		})
	return { handle, reruns, run, newer }
}

test('each completion requests at most one retry and releases its runner', () => {
	const { handle, reruns, run } = fakeGitHub()
	for (let attempt = 1; attempt < maxAttempts; attempt++) {
		assert.deepEqual(handle(attempt), { action: 'rerun', attempt })
		assert.equal(reruns.length, attempt)
		assert.equal(reruns.at(-1), `run rerun 5 --failed --repo ${repo}`)
		// A duplicate event after a fast retry must not retry the next attempt.
		assert.equal(handle(attempt).action, 'none')
		assert.equal(reruns.length, attempt)
	}
	assert.throws(
		() => handle(maxAttempts),
		/Release mac arm64 got no hosted runner in 4 attempts/,
	)
	assert.equal(reruns.length, maxAttempts - 1)
	run.conclusion = 'success'
	assert.equal(handle(maxAttempts).action, 'none')
})

test('an in-progress run never gets another retry', () => {
	const { handle, reruns } = fakeGitHub({ status: 'in_progress' })
	assert.equal(handle(1).action, 'none')
	assert.deepEqual(reruns, [])
})

test('a manual retry during inspection supersedes the completion event', () => {
	const { handle, reruns } = fakeGitHub({
		onInspect(run) {
			run.run_attempt++
		},
	})
	assert.equal(handle(1).action, 'none')
	assert.deepEqual(reruns, [])
})

const starvedBinaries = [
	job(11, 'mac arm64', 'cancelled'),
	job(12, 'mac x64', 'success'),
	job(13, 'linux x64', 'success'),
]

test('Desktop binaries re-runs a starved leg', () => {
	const decision = decideRerun({
		attempt: 1,
		jobs: starvedBinaries,
		annotations: new Map([[11, noRunner]]),
		watch: watches.binaries,
	})
	assert.equal(decision.action, 'rerun')
	assert.match(decision.reason, /mac arm64 got no hosted runner/)
})

test('Desktop binaries leaves real failures and superseded runs alone', () => {
	for (const input of [
		{
			annotations: new Map([
				[
					11,
					[
						'Canceling since a higher priority waiting request for desktop-binaries-refs/pull/1/merge exists',
					],
				],
			]),
		},
		{
			annotations: new Map([[11, noRunner]]),
			newerRun: { id: 9, head_sha: 'c'.repeat(40) },
		},
		{ annotations: new Map(), jobs: [job(13, 'linux x64', 'success')] },
	]) {
		const decision = decideRerun({
			attempt: 1,
			jobs: starvedBinaries,
			...input,
			watch: watches.binaries,
		})
		assert.equal(decision.action, 'none')
	}
})

test('Desktop binaries fails once the starved leg runs out of attempts', () => {
	const decision = decideRerun({
		attempt: maxAttempts,
		jobs: starvedBinaries,
		annotations: new Map([[11, noRunner]]),
		watch: watches.binaries,
	})
	assert.equal(decision.action, 'fail')
	assert.match(decision.reason, /mac arm64 got no hosted runner in 4 attempts/)
})

test('a newer binary run supersedes even the same commit, but only in the same head repository', () => {
	for (const full_name of [repo, 'another/kody']) {
		const { handle, reruns, run, newer } = fakeGitHub({
			conclusion: 'cancelled',
		})
		newer.push({
			...run,
			id: 9,
			head_repository: { full_name },
			created_at: '2026-11-13T18:50:00Z',
		})
		const result = handle(1, watches.binaries)
		assert.equal(result.action, full_name === repo ? 'none' : 'rerun')
		assert.equal(reruns.length, full_name === repo ? 0 : 1)
	}
})
