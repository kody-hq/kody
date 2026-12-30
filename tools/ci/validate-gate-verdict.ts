/**
 * ✅ Validate gate verdict from `toJSON(needs)`.
 *
 * Require all jobs in the selected path. Nightly Validate also requires
 * the CLI runtime step and both Workers shards. Only a budget timeout
 * can defer a shard to a fresh runner. Only an unassigned macOS job can
 * defer to the other runner pool.
 *
 * A job that never got a runner is `infra`, not a code failure: it gets its own
 * annotation, and the gate still fails so an unverified tree is never stamped.
 *
 *   NEEDS='${{ toJSON(needs) }}' GITHUB_EVENT_NAME=push node tools/ci/validate-gate-verdict.ts
 */
import { appendFileSync } from 'node:fs'
import { isExecutedDirectly } from '../node-runtime.ts'

type Need = { result?: string; outputs?: Record<string, string | undefined> }
export type Needs = Record<string, Need | undefined>
export type Verdict = 'pass' | 'infra' | 'fail'
export type JobVerdict = { job: string; verdict: Verdict; detail: string }

const neverAssigned = 'abandoned'
export const macosOnMainDetail = 'skipped on main; covered by Nightly Validate'
export const deployRehearsalNotRequiredDetail =
	'skipped (no deploy-path changes)'
export const deployRehearsalForkPrDetail =
	'skipped on fork PR (rehearsal secrets are restricted to same-repo PRs)'
const deployRehearsalBlockedByStaticDetail = 'skipped (static did not succeed)'
const workersShards = [1, 2]
const unaffected = 'not affected by changed paths'
const signedChecks = 'covered by signed local Ship checks'
const buildOnlyDetail = 'release built without CI tests'
const nightlyOnly = [
	'node',
	'workers',
	'workers_retry',
	'e2e',
	'ui_verify',
	'cli',
]

function plain(job: string, need: Need | undefined): JobVerdict {
	const result = need?.result ?? 'missing'
	if (result === 'success') return { job, verdict: 'pass', detail: 'success' }
	if (result === neverAssigned) {
		return {
			job,
			verdict: 'infra',
			detail: 'never assigned a runner (abandoned)',
		}
	}
	return { job, verdict: 'fail', detail: result }
}

function workersShard(needs: Needs, shard: number): JobVerdict {
	const job = `workers ${shard}/${workersShards.length}`
	const first = needs.workers?.outputs?.[`outcome_${shard}`]
	if (first === 'pass') return { job, verdict: 'pass', detail: 'passed' }
	if (!first) {
		return needs.workers?.result === neverAssigned
			? { job, verdict: 'infra', detail: 'never assigned a runner (abandoned)' }
			: {
					job,
					verdict: 'fail',
					detail: `no outcome reported (workers=${needs.workers?.result ?? 'missing'})`,
				}
	}
	if (first !== 'timeout') {
		return { job, verdict: 'fail', detail: `attempt 1 ${first}` }
	}
	const retry = needs.workers_retry?.outputs?.[`outcome_${shard}`]
	if (retry === 'pass') {
		return {
			job,
			verdict: 'pass',
			detail: 'attempt 1 hit the budget; passed on a fresh runner',
		}
	}
	if (!retry && needs.workers_retry?.result === neverAssigned) {
		return {
			job,
			verdict: 'infra',
			detail: 'attempt 1 hit the budget; retry never assigned a runner',
		}
	}
	return {
		job,
		verdict: 'fail',
		detail: `attempt 1 hit the budget; retry ${retry ?? needs.workers_retry?.result ?? 'missing'}`,
	}
}

export function classifyMacosNeeds(needs: Needs): JobVerdict {
	const job = 'host_commands_macos'
	const primary = needs.host_commands_macos?.result ?? 'missing'
	if (primary === 'success') {
		if (needs.host_commands_macos_fallback?.result !== 'skipped')
			return plain(
				'host_commands_macos_fallback',
				needs.host_commands_macos_fallback,
			)
		return plain(job, needs.host_commands_macos)
	}
	if (primary !== neverAssigned)
		return { job, verdict: 'fail', detail: primary }
	const fallback = needs.host_commands_macos_fallback?.result ?? 'missing'
	if (fallback === 'success') {
		return {
			job,
			verdict: 'pass',
			detail:
				'primary pool never assigned a runner; passed on the other macOS pool',
		}
	}
	if (fallback === neverAssigned) {
		return {
			job,
			verdict: 'infra',
			detail: 'neither macos-15 nor macos-15-intel was assigned a runner',
		}
	}
	return {
		job,
		verdict: 'fail',
		detail: `primary pool never assigned a runner; macOS fallback ${fallback}`,
	}
}

function optional(
	job: string,
	need: Need | undefined,
	skipReason?: string,
): JobVerdict {
	if (skipReason && need?.result === 'skipped')
		return { job, verdict: 'pass', detail: skipReason }
	return plain(job, need)
}

function deployRehearsal(
	needs: Needs,
	options: { event?: string; ref?: string; isForkPr?: boolean },
): JobVerdict {
	const required = needs.static?.outputs?.deploy_rehearsal_required
	const job = 'deploy_rehearsal'
	const need = needs.deploy_rehearsal
	const result = need?.result ?? 'missing'
	if (required === 'false')
		return optional(job, need, deployRehearsalNotRequiredDetail)
	if (needs.static?.result === 'success' && required !== 'true')
		return { job, verdict: 'fail', detail: 'missing deploy rehearsal decision' }
	if (options.isForkPr && result === 'skipped') {
		return {
			job,
			verdict: 'pass',
			detail: deployRehearsalForkPrDetail,
		}
	}
	if (needs.static?.result !== 'success' && result === 'skipped') {
		return {
			job,
			verdict: 'pass',
			detail: deployRehearsalBlockedByStaticDetail,
		}
	}
	return plain(job, need)
}

// The build-only policy and signed checks waive the same test jobs. Neither
// can mask an actual failure, an absent job or a new required dependency.
function checkSkippedTests(
	needs: Needs,
	jobs: Array<JobVerdict>,
	skipRehearsal = false,
) {
	const skipped = [
		'checks',
		...nightlyOnly,
		'cli_windows',
		'host_commands_macos',
		'host_commands_macos_fallback',
		...(skipRehearsal ? ['deploy_rehearsal'] : []),
	]
	for (const job of skipped) {
		const result = needs[job]?.result
		if (result !== 'skipped')
			jobs.push({
				job,
				verdict: 'fail',
				detail: 'expected skipped, got ' + (result ?? 'missing'),
			})
	}
	for (const job of Object.keys(needs)) {
		if (
			!skipped.includes(job) &&
			!['tested_tree', 'static', 'deploy_rehearsal'].includes(job)
		)
			jobs.push(plain(job, needs[job]))
	}
	return jobs
}

// A builder supplies evidence only. GitHub must still produce the release for
// that exact tree, check it against the base, and rule out a deploy rehearsal.
function builderJobs(
	needs: Needs,
	tree: string,
	ordinaryPr: boolean,
): Array<JobVerdict> {
	const outputs = needs.static?.outputs
	const matches =
		ordinaryPr &&
		needs.tested_tree?.outputs?.skip === 'false' &&
		/^[a-f0-9]{40}$/.test(tree) &&
		outputs?.release_tree === tree &&
		outputs.skew_checked_base === 'true' &&
		outputs.deploy_rehearsal_required === 'false'
	const jobs: Array<JobVerdict> = [
		plain('tested_tree', needs.tested_tree),
		plain('static', needs.static),
		{
			job: 'local_validation',
			verdict: matches ? 'pass' : 'fail',
			detail: matches
				? signedChecks
				: 'expected a same-repo PR, matching release tree, checked base and no rehearsal',
		},
	]
	return checkSkippedTests(needs, jobs, true)
}

export function classifyValidateNeeds(
	needs: Needs,
	options: {
		event?: string
		ref?: string
		nightly?: boolean
		buildOnly?: boolean
		isForkPr?: boolean
	} = {},
) {
	const pr = options.event === 'pull_request'
	const builderTree = needs.tested_tree?.outputs?.builder_tree
	const buildTree = needs.tested_tree?.outputs?.build_only_tree
	if (options.buildOnly || buildTree) {
		const trusted = pr
			? options.isForkPr === false
			: options.event === 'push' && options.ref === 'refs/heads/main'
		const matches =
			options.buildOnly &&
			trusted &&
			!options.nightly &&
			!builderTree &&
			needs.tested_tree?.outputs?.skip === 'false' &&
			buildTree &&
			/^[a-f0-9]{40}$/.test(buildTree) &&
			needs.static?.outputs?.release_tree === buildTree &&
			needs.static.outputs.skew_checked_base === 'true'
		return verdictFor(
			checkSkippedTests(needs, [
				plain('tested_tree', needs.tested_tree),
				plain('static', needs.static),
				deployRehearsal(needs, options),
				{
					job: 'build_only',
					verdict: matches ? 'pass' : 'fail',
					detail: matches
						? buildOnlyDetail
						: 'missing build-only authorization, matching tree or base compatibility',
				},
			]),
		)
	}
	if (builderTree) {
		const jobs = builderJobs(
			needs,
			builderTree,
			pr && !options.nightly && options.isForkPr === false,
		)
		return verdictFor(jobs)
	}
	const targeted = needs.checks?.outputs?.targeted_tree
	const paths =
		!options.nightly &&
		(pr || targeted) &&
		needs.tested_tree?.result === 'success'
			? needs.tested_tree.outputs
			: undefined
	const skipNative = paths?.native === 'false' ? unaffected : undefined
	const main =
		!options.nightly &&
		(options.event === 'push' ||
			(options.event === 'workflow_dispatch' &&
				options.ref === 'refs/heads/main'))
	const noLookup =
		options.event === 'workflow_dispatch' || options.event === 'schedule'
	const macSkipped =
		needs.host_commands_macos?.result === 'skipped' &&
		needs.host_commands_macos_fallback?.result === 'skipped'
	const retry = workersShards.some(
		(shard) => needs.workers?.outputs?.[`outcome_${shard}`] === 'timeout',
	)
	const jobs: Array<JobVerdict> = [
		optional(
			'tested_tree',
			needs.tested_tree,
			noLookup ? 'no tree lookup for this event' : undefined,
		),
		plain('static', needs.static),
		plain('checks', needs.checks),
		optional('cli_windows', needs.cli_windows, skipNative),
		macSkipped
			? optional(
					'host_commands_macos',
					needs.host_commands_macos,
					main ? macosOnMainDetail : skipNative,
				)
			: classifyMacosNeeds(needs),
		deployRehearsal(needs, options),
	]
	if (targeted) {
		const matches =
			!options.nightly &&
			['pull_request', 'push', 'merge_group', 'workflow_dispatch'].includes(
				options.event ?? '',
			) &&
			/^[0-9a-f]{40}$/.test(targeted) &&
			needs.static?.outputs?.release_tree === targeted
		jobs.push({
			job: 'targeted_tests',
			verdict: matches ? 'pass' : 'fail',
			detail: matches
				? 'tested the release tree'
				: 'missing or mismatched release tree or unexpected targeted run',
		})
		for (const job of nightlyOnly) {
			const result = needs[job]?.result
			if (result !== 'skipped')
				jobs.push({
					job,
					verdict: 'fail',
					detail: 'expected skipped, got ' + (result ?? 'missing'),
				})
		}
	} else {
		jobs.push(
			...['node', 'e2e', 'ui_verify', 'cli', 'workers'].map((job) =>
				plain(job, needs[job]),
			),
			optional(
				'dev_runtime',
				{ result: needs.cli?.outputs?.dev_runtime ?? 'missing' },
				paths?.dev_runtime === 'false' ? unaffected : undefined,
			),
			...workersShards.map((shard) => workersShard(needs, shard)),
		)
		if (retry || needs.workers_retry?.result !== 'skipped')
			jobs.push(plain('workers_retry', needs.workers_retry))
	}
	// A new workflow dependency is required by default, even before it
	// gets a special case here.
	for (const job of Object.keys(needs)) {
		if (
			(targeted && nightlyOnly.includes(job)) ||
			job === 'workers_retry' ||
			job === 'host_commands_macos_fallback'
		)
			continue
		if (!jobs.some((entry) => entry.job === job))
			jobs.push(plain(job, needs[job]))
	}
	return verdictFor(jobs)
}

function verdictFor(jobs: Array<JobVerdict>) {
	const verdict: Verdict = jobs.some((job) => job.verdict === 'fail')
		? 'fail'
		: jobs.some((job) => job.verdict === 'infra')
			? 'infra'
			: 'pass'
	return { verdict, jobs }
}

export function renderVerdict(
	result: ReturnType<typeof classifyValidateNeeds>,
) {
	const annotations = result.jobs.flatMap((job) => {
		if (job.verdict === 'fail') {
			return [`::error title=Validate failed: ${job.job}::${job.detail}`]
		}
		if (job.verdict === 'infra') {
			return [
				`::error title=CI infrastructure, not a code failure: ${job.job}::${job.detail}. No code ran; re-run the job once a runner is available.`,
			]
		}
		if (job.detail === buildOnlyDetail)
			return ['::notice title=Build only::Routine GitHub tests were skipped.']
		if (job.detail === signedChecks || job.job === 'targeted_tests') return []
		if (job.detail === macosOnMainDetail) {
			return [`::notice title=Not gating deploy: ${job.job}::${job.detail}`]
		}
		if (job.detail === deployRehearsalForkPrDetail) {
			return [`::notice title=Not gating fork PR: ${job.job}::${job.detail}`]
		}
		if (
			job.detail === deployRehearsalNotRequiredDetail ||
			job.detail === deployRehearsalBlockedByStaticDetail ||
			job.detail === unaffected ||
			job.detail === 'no tree lookup for this event'
		) {
			return []
		}
		return job.detail === 'success' || job.detail === 'passed'
			? []
			: [`::notice title=Recovered: ${job.job}::${job.detail}`]
	})
	const icon = { pass: '✅', infra: '🏗️', fail: '❌' }
	const heading = {
		pass: result.jobs.some((job) => job.job === 'build_only')
			? 'Release built. Routine GitHub tests were skipped.'
			: '✅ All checks passed',
		infra:
			'🏗️ CI infrastructure: a job never got a runner (not a code failure)',
		fail: '❌ Validate failed',
	}[result.verdict]
	const summary = [
		`### ${heading}`,
		'',
		'| Job | Verdict | Detail |',
		'| --- | --- | --- |',
		...result.jobs.map(
			(job) =>
				`| ${job.job} | ${icon[job.verdict]} ${job.verdict} | ${job.detail} |`,
		),
		'',
	].join('\n')
	return { annotations, summary }
}

if (isExecutedDirectly(import.meta.url)) {
	const result = classifyValidateNeeds(JSON.parse(process.env.NEEDS ?? '{}'), {
		event: process.env.GITHUB_EVENT_NAME,
		ref: process.env.GITHUB_REF,
		isForkPr: process.env.GITHUB_PR_IS_FORK === 'true',
		nightly: process.env.VALIDATE_NIGHTLY === 'true',
		buildOnly: process.env.VALIDATE_BUILD_ONLY === 'true',
	})
	const { annotations, summary } = renderVerdict(result)
	for (const line of annotations) console.log(line)
	for (const job of result.jobs)
		console.log(`${job.job}=${job.verdict} (${job.detail})`)
	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
	}
	if (
		process.env.VALIDATE_NIGHTLY === 'true' &&
		result.verdict === 'infra' &&
		result.jobs.every(
			(job) => job.verdict === 'pass' || job.job === 'host_commands_macos',
		) &&
		process.env.GITHUB_OUTPUT
	) {
		appendFileSync(process.env.GITHUB_OUTPUT, 'macos_unassigned_only=true\n')
	}
	process.exitCode = result.verdict === 'pass' ? 0 : 1
}
