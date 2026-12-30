import { spawnSync } from 'node:child_process'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { data, Evaluator, Lexer, Parser } from '@actions/expressions'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { binariesPlan } from '../../packages/desktop/scripts/binaries-plan.cjs'
import { unitJobResult } from './run-unit-job.ts'
import {
	classifyValidateNeeds,
	renderVerdict,
	type Needs,
} from './validate-gate-verdict.ts'

type Step = {
	name?: string
	id?: string
	run?: string
	uses?: string
	if?: string
	env?: Record<string, string>
	with?: Record<string, unknown>
}
type Job = {
	needs?: string | Array<string>
	if?: string
	uses?: string
	permissions?: Record<string, string>
	env?: Record<string, string>
	outputs?: Record<string, string>
	steps: Array<Step>
	strategy?: {
		'fail-fast': boolean
		matrix: { shard: Array<number> | string }
	}
	'runs-on': string
}

function shardIndexes(job: Job) {
	const shards = job.strategy?.matrix.shard
	if (!Array.isArray(shards)) throw new Error('Expected a static shard matrix')
	return shards
}

function workflow(name: string) {
	const source = readFileSync(
		new URL(`../../.github/workflows/${name}.yml`, import.meta.url),
		'utf8',
	)
	return parse(source) as {
		env: Record<string, string>
		jobs: Record<string, Job>
		on: Record<string, unknown>
		permissions: Record<string, string>
	}
}

const { env, jobs } = workflow('validate')

// Evaluate the checked-in conditions with GitHub's expression engine.
// These scenarios all describe a live, non-cancelled run.
function evaluate(
	source: string,
	context: Record<string, unknown>,
	failed = false,
) {
	const functions = ['always', 'cancelled', 'failure'].map((name) => ({
		name,
		minArgs: 0,
		maxArgs: 0,
		call: () =>
			new data.BooleanData(name === 'always' || (name === 'failure' && failed)),
	}))
	const expression = source.replace(/^\$\{\{|\}\}$/g, '')
	const { tokens } = new Lexer(expression).lex()
	const tree = new Parser(tokens, Object.keys(context), functions).parse()
	const result = new Evaluator(
		tree,
		JSON.parse(JSON.stringify(context), data.reviver),
		new Map(functions.map((f) => [f.name, f])),
	).evaluate()
	return JSON.parse(JSON.stringify(result, data.replacer)) as unknown
}

test.each([
	['pass', 'pass', []],
	['timeout', 'pass', [1]],
	['pass', 'timeout', [2]],
	['timeout', 'timeout', [1, 2]],
	['fail', 'timeout', []],
] as const)(
	'Workers results %s and %s request only the necessary retry runners',
	(outcome_1, outcome_2, expected) => {
		const result = outcome_1 === 'fail' ? 'failure' : 'success'
		const context = {
			needs: { workers: { result, outputs: { outcome_1, outcome_2 } } },
		}
		const retry = jobs.workers_retry!
		const matrix = retry.strategy!.matrix.shard
		const shards = evaluate(retry.if!, context)
			? evaluate(String(matrix), context)
			: []
		expect(shards).toEqual(expected)
	},
)

test('switching a PR to draft cancels stale runs, and marking it ready restarts them', () => {
	for (const name of ['validate', 'desktop-binaries']) {
		expect(workflow(name).on.pull_request).toMatchObject({
			types: expect.arrayContaining(['converted_to_draft', 'ready_for_review']),
		})
	}
	const { plan, build } = workflow('desktop-binaries').jobs
	for (const draft of [true, false]) {
		const github = {
			event_name: 'pull_request',
			event: { pull_request: { draft } },
		}
		expect(evaluate(plan!.if!, { github, vars: {} })).toBe(!draft)
	}
	for (const unchanged of [undefined, 'false', 'true']) {
		const needs = { plan: { outputs: { unchanged } } }
		expect(evaluate(build!.if!, { needs })).toBe(unchanged !== 'true')
	}
})

test.each(['desktop-binaries-watch', 'desktop-release-watch'])(
	'%s handles each failed retry on its own completion event',
	(name) => {
		const { watch } = workflow(name).jobs
		const bot = 'github-actions[bot]'
		const release = name === 'desktop-release-watch'
		function selected(
			conclusion: string,
			run_attempt: number,
			login = bot,
			head_branch = 'main',
		) {
			const workflow_run = {
				conclusion,
				run_attempt,
				head_branch,
				triggering_actor: { login },
			}
			return evaluate(watch!.if!, { github: { event: { workflow_run } } })
		}
		expect(selected('failure', 1, 'author')).toBe(true)
		expect(selected('failure', 1)).toBe(false)
		expect(selected('failure', 2)).toBe(true)
		expect(selected('cancelled', 3)).toBe(true)
		expect(selected('failure', 4)).toBe(true)
		expect(selected('success', 2)).toBe(false)
		expect(selected('failure', 2, bot, 'feature')).toBe(!release)
		expect(selected('cancelled', 1, 'author')).toBe(!release)
		const step = watch!.steps.find((s) =>
			s.run?.endsWith('/release-runner-watch.cjs'),
		)
		expect(step?.env).toMatchObject({
			WATCHED_RUN_ID: '${{ github.event.workflow_run.id }}',
			WATCHED_ATTEMPT: '${{ github.event.workflow_run.run_attempt }}',
		})
	},
)

const linux = ['static', 'checks', 'node', 'workers', 'e2e', 'ui_verify', 'cli']
const full = [...linux, 'host_commands_macos', 'cli_windows']

test.each(['', 'custom-linux'])(
	'the tested-tree stamp tracks the suite runner with CI_RUNNER=%s',
	(CI_RUNNER) => {
		const context = { vars: { CI_RUNNER }, github: { event_name: 'push' } }
		const runner = evaluate(env.VALIDATE_RUNNER!, context)
		expect(runner).toBe(CI_RUNNER || 'ubuntu-24.04')
		for (const id of [...linux, 'workers_retry', 'deploy_rehearsal']) {
			expect(evaluate(jobs[id]!['runs-on'], context)).toBe(runner)
		}
		for (const id of ['tested_tree', 'e2e_report', 'validate']) {
			expect(jobs[id]!['runs-on']).toBe('ubuntu-24.04')
		}
	},
)

test('manual and emergency cold runs disable both caches and any trusted tree shortcut', () => {
	const secrets = {
		NX_SELF_HOSTED_REMOTE_CACHE_READ_TOKEN: 'reader',
		NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'writer',
	}
	const fork = (value: boolean, full_name = 'kody-hq/kody') => ({
		event_name: 'pull_request',
		repository: 'kody-hq/kody',
		event: { pull_request: { head: { repo: { fork: value, full_name } } } },
	})
	for (const [github, expected] of [
		[{ event_name: 'push', ref: 'refs/heads/main' }, 'writer'],
		[fork(false), 'writer'],
		[fork(true), 'reader'],
		[fork(false, 'different/owner'), 'reader'],
		[
			{
				event_name: 'pull_request',
				repository: 'kody-hq/kody',
				event: { pull_request: { head: { repo: null } } },
			},
			'reader',
		],
		[{ event_name: 'merge_group' }, 'reader'],
	] as const) {
		const normal = { github, vars: {}, inputs: {}, secrets }
		const token = env.NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN!
		expect(evaluate(token, normal)).toBe(expected)
		if (expected === 'reader')
			expect(
				evaluate(token, {
					...normal,
					secrets: { ...secrets, NX_SELF_HOSTED_REMOTE_CACHE_READ_TOKEN: '' },
				}),
			).toBe('')
		for (const override of [
			{ vars: { VALIDATE_NO_CACHE: 'true' } },
			{ inputs: { no_cache: true } },
		]) {
			const context = { ...normal, ...override }
			expect(evaluate(env.VALIDATE_NO_CACHE!, context)).toBe('true')
			expect(evaluate(env.NX_SKIP_NX_CACHE!, context)).toBe('true')
			expect(evaluate(token, context)).toBe('')
			const lookup = jobs.tested_tree!.steps.filter((step) =>
				step.run?.includes('tested-tree.ts lookup'),
			)
			expect(lookup).toHaveLength(2)
			for (const step of lookup)
				expect(
					evaluate(step.if!, { github, env: { VALIDATE_NO_CACHE: 'true' } }),
				).toBe(false)
		}
	}
})

test('cold runs still publish the PR evidence required to reserve a merge', () => {
	const repository = 'kody-hq/kody'
	const context = {
		github: {
			event_name: 'pull_request',
			repository,
			event: { pull_request: { head: { repo: { full_name: repository } } } },
		},
		env: { VALIDATE_NO_CACHE: 'true' },
		vars: { VALIDATE_NO_CACHE: 'true' },
		steps: {
			passed: { outcome: 'success' },
			worker_bundles: { outcome: 'success' },
		},
		needs: { static: { outputs: { skew_checked_base: 'true' } } },
	}
	const archive = jobs.static!.steps.find((step) =>
		String(step.with?.name).startsWith('worker-release-'),
	)
	const stamp = jobs.validate!.steps.find(
		(step) => step.run === 'node tools/ci/tested-tree.ts stamp',
	)
	expect(evaluate(archive!.if!, context)).toBe(true)
	expect(evaluate(stamp!.if!, context)).toBe(true)
	context.needs.static.outputs.skew_checked_base = 'false'
	expect(evaluate(stamp!.if!, context)).toBe(false)
})

test('the validation pool never receives forks, queued trees or deploy credentials', () => {
	const vars = { VALIDATE_RUNNER: 'validation', CI_RUNNER: 'deploy' }
	const pr = (fork: boolean, full_name = 'kody-hq/kody') => ({
		vars,
		github: {
			event_name: 'pull_request',
			repository: 'kody-hq/kody',
			event: { pull_request: { head: { repo: { fork, full_name } } } },
		},
	})
	expect(evaluate(env.VALIDATE_RUNNER!, pr(false))).toBe('validation')
	expect(evaluate(env.VALIDATE_RUNNER!, pr(false, 'different/owner'))).toBe(
		'ubuntu-24.04',
	)
	expect(evaluate(env.VALIDATE_RUNNER!, pr(true))).toBe('ubuntu-24.04')
	expect(
		evaluate(env.VALIDATE_RUNNER!, {
			vars,
			github: { event_name: 'merge_group' },
		}),
	).toBe('ubuntu-24.04')
	expect(evaluate(jobs.deploy_rehearsal!['runs-on'], pr(false))).toBe('deploy')
	expect(jobs.validate!['runs-on']).toBe('ubuntu-24.04')
})

test('Validate and Desktop binaries fit together on GitHub Free for a native PR', () => {
	// Both workflows fan out after one planning job. The rehearsal, retries
	// and verdict can only start after their dependencies release runners.
	const validate = full.reduce((count, id) => {
		const job = jobs[id]!
		return count + (job.strategy ? shardIndexes(job).length : 1)
	}, 0)
	const installers = binariesPlan('pull_request').include.length
	expect(validate + installers).toBeLessThanOrEqual(20)
})

test.each([
	['pull_request', true, {}, []],
	['pull_request', false, { native: 'false' }, ['static', 'checks']],
	[
		'pull_request',
		false,
		{},
		['static', 'checks', 'host_commands_macos', 'cli_windows'],
	],
	[
		'pull_request',
		false,
		{ native: 'true' },
		['static', 'checks', 'host_commands_macos', 'cli_windows'],
	],
	['pull_request', false, { builder_tree: 'a'.repeat(40) }, ['static']],
	['schedule', false, {}, full],
	['push', false, { skip: 'true' }, []],
	['push', false, { skip: 'false', native: 'false' }, ['static', 'checks']],
	[
		'merge_group',
		false,
		{ skip: 'false', native: 'false' },
		['static', 'checks'],
	],
	['push', false, { skip: 'false' }, ['static', 'checks', 'cli_windows']],
	[
		'merge_group',
		false,
		{ skip: 'false' },
		['static', 'checks', 'host_commands_macos', 'cli_windows'],
	],
	['workflow_dispatch', false, {}, ['static', 'checks', 'cli_windows']],
] as const)(
	'selects runners for %s with draft=%s and outputs %j',
	(event, draft, outputs, expected) => {
		const github = {
			event_name: event,
			ref:
				event === 'pull_request'
					? 'refs/pull/1/merge'
					: event === 'merge_group'
						? 'refs/heads/gh-readonly-queue/main/pr-1'
						: 'refs/heads/main',
			event: { pull_request: { draft } },
		}
		const lookup = evaluate(jobs.tested_tree!.if!, { github })
		expect(lookup).toBe(
			!draft && event !== 'schedule' && event !== 'workflow_dispatch',
		)
		const inputs = { nightly: event === 'schedule' }
		const needs = {
			tested_tree: { result: lookup ? 'success' : 'skipped', outputs },
		}
		const requested = Object.entries(jobs)
			.filter(
				([, job]) =>
					job.needs === 'tested_tree' &&
					evaluate(job.if!, { github, inputs, needs }),
			)
			.map(([id]) => id)
		expect(requested.sort()).toEqual(expected.toSorted())
	},
)

test('only Nightly Validate selects the entire suite, including a manual nightly dispatch', () => {
	const nightly = workflow('nightly-validate')
	expect(nightly.on.schedule).toEqual([{ cron: '23 9 * * *' }])
	expect(nightly.jobs.suite).toMatchObject({ with: { nightly: true } })
	const checks = jobs.checks!
	expect(checks.outputs?.targeted_tree).toContain('steps.targeted.outputs.tree')
	const targeted = checks.steps.find((step) => step.id === 'targeted')!
	expect(targeted.run).toBe('node tools/ci/test-changes.ts')
	for (const enabled of [true, false]) {
		const context = {
			inputs: { nightly: enabled },
			github: { event_name: 'workflow_dispatch' },
			needs: { tested_tree: { result: 'skipped', outputs: {} } },
		}
		for (const id of ['node', 'workers', 'e2e', 'ui_verify', 'cli'])
			expect(evaluate(jobs[id]!.if!, context)).toBe(enabled)
		expect(evaluate(targeted.if!, context)).toBe(!enabled)
		expect(
			evaluate(
				checks.steps.find((step) => step.id === 'registry')!.if!,
				context,
			),
		).toBe(enabled)
	}
})

test('builder verification uses main policy and is opt-in for same-repo PRs only', () => {
	const job = jobs.tested_tree!
	const verifier = job.steps.find((s) => s.id === 'builder')!
	expect(verifier.run).toContain("git show 'HEAD^1:tools/ci/ship-evidence.ts'")
	const repository = 'kody-hq/kody'
	const context = {
		github: {
			event_name: 'pull_request',
			repository,
			event: {
				pull_request: {
					head: { repo: { full_name: repository, fork: false } },
					base: { ref: 'main' },
				},
			},
		},
		env: { SHIP_BUILDER_KEYS: 'key', VALIDATE_NO_CACHE: 'false' },
		inputs: { nightly: false },
	}
	const enabled = (changes: Partial<typeof context>) =>
		evaluate(verifier.if!, { ...context, ...changes })
	expect(enabled({})).toBe(true)
	for (const event_name of [
		'push',
		'merge_group',
		'workflow_dispatch',
		'schedule',
	]) {
		expect(enabled({ github: { ...context.github, event_name } })).toBe(false)
	}
	expect(enabled({ env: { ...context.env, SHIP_BUILDER_KEYS: '' } })).toBe(
		false,
	)
	expect(enabled({ env: { ...context.env, VALIDATE_NO_CACHE: 'true' } })).toBe(
		false,
	)
	expect(enabled({ inputs: { nightly: true } })).toBe(false)
	context.github.event.pull_request.head.repo.fork = true
	expect(enabled({})).toBe(false)
	context.github.event.pull_request.head.repo = {
		full_name: 'another/repo',
		fork: false,
	}
	expect(enabled({})).toBe(false)
	for (const outcome of ['success', 'failure', 'skipped']) {
		const tree = 'a'.repeat(40)
		expect(
			evaluate(job.outputs!.builder_tree!, {
				steps: { builder: { outcome, outputs: { tree } } },
			}),
		).toBe(outcome === 'success' ? tree : '')
	}
})

test('build only is opt-in for trusted automatic changes and leaves manual and nightly checks available', () => {
	const repository = 'kody-hq/kody'
	const pr = {
		repository,
		event_name: 'pull_request',
		event: {
			pull_request: {
				draft: false,
				base: { ref: 'main' },
				head: { repo: { full_name: repository, fork: false } },
			},
		},
	}
	const main = { repository, event_name: 'push', ref: 'refs/heads/main' }
	const enabled = { KODY_CI_MODE: 'build-only' }
	const desktop = workflow('desktop-binaries').jobs.plan!
	for (const [github, vars, expected] of [
		[pr, enabled, true],
		[main, enabled, true],
		[pr, {}, false],
		[pr, { KODY_CI_MODE: 'other' }, false],
		[main, { ...enabled, VALIDATE_NO_CACHE: 'true' }, false],
		[{ ...main, ref: 'refs/heads/other' }, enabled, false],
		[{ ...main, event_name: 'workflow_dispatch' }, enabled, false],
		[{ ...main, event_name: 'merge_group' }, enabled, false],
		[{ ...pr, repository: 'other/repo' }, enabled, false],
		...[
			{ full_name: repository, fork: true },
			{ full_name: 'other/repo', fork: false },
			null,
		].map(
			(repo) =>
				[
					{
						...pr,
						event: {
							pull_request: { ...pr.event.pull_request, head: { repo } },
						},
					},
					enabled,
					false,
				] as const,
		),
	] as const) {
		const context = { github, vars, inputs: { nightly: false } }
		expect(evaluate(env.VALIDATE_BUILD_ONLY!, context)).toBe(String(expected))
		expect(evaluate(desktop.if!, context)).toBe(!expected)
		expect(
			evaluate(env.VALIDATE_BUILD_ONLY!, {
				...context,
				inputs: { nightly: true },
			}),
		).toBe('false')
	}
})

test('build only runs the release, keeps its safeguards and rejects missing evidence', () => {
	const tree = 'a'.repeat(40)
	const needs: Needs = Object.fromEntries(
		(jobs.validate!.needs as Array<string>).map((id) => [
			id,
			{ result: 'skipped' },
		]),
	)
	needs.tested_tree = {
		result: 'success',
		outputs: { skip: 'false', build_only_tree: tree },
	}
	needs.static = {
		result: 'success',
		outputs: {
			release_tree: tree,
			skew_checked_base: 'true',
			deploy_rehearsal_required: 'false',
		},
	}
	const context = {
		needs,
		inputs: { nightly: false },
		github: { event_name: 'push', ref: 'refs/heads/main' },
		steps: { worker_bundles: { outcome: 'success' } },
	}
	const selected = Object.entries(jobs)
		.filter(
			([, job]) => job.needs === 'tested_tree' && evaluate(job.if!, context),
		)
		.map(([id]) => id)
	expect(selected).toEqual(['static'])
	const steps = jobs.static!.steps
	function expectEnabled(step: Step | undefined, label: string) {
		if (!step?.if || evaluate(step.if, context) !== true)
			throw new Error(`Release safeguard ${label} is missing or disabled`)
	}
	for (const id of ['worker_bundles', 'worker_skew', 'deploy_rehearsal_filter'])
		expectEnabled(
			steps.find((step) => step.id === id),
			id,
		)
	for (const command of [
		'pnpm run migrations:check',
		'node tools/ci/migration-contract.ts',
		'pnpm run deploy-guardrails:check',
		'pnpm run audit:prod',
	])
		expectEnabled(
			steps.find((step) => step.run === command),
			command,
		)
	expectEnabled(
		steps.find((step) => String(step.with?.name).startsWith('worker-release-')),
		'Worker release upload',
	)
	expect(
		evaluate(
			steps.find((step) => step.run === 'pnpm run docs:check')!.if!,
			context,
		),
	).toBe(false)
	const pr = { event: 'pull_request', isForkPr: false, buildOnly: true }
	const main = { event: 'push', ref: 'refs/heads/main', buildOnly: true }
	for (const opts of [pr, main]) {
		expect(classifyValidateNeeds(needs, opts).verdict).toBe('pass')
		for (const id of [...Object.keys(needs), 'future_check']) {
			expect(
				classifyValidateNeeds(
					{ ...needs, [id]: { ...needs[id], result: 'failure' } },
					opts,
				).verdict,
			).toBe('fail')
		}
	}
	for (const opts of [
		{ ...pr, buildOnly: false },
		{ ...pr, isForkPr: true },
		{ ...pr, nightly: true },
		{ ...main, ref: 'refs/heads/other' },
		{ ...main, event: 'workflow_dispatch' },
	])
		expect(classifyValidateNeeds(needs, opts).verdict).toBe('fail')
	for (const change of [
		{ skew_checked_base: 'false' },
		{ release_tree: 'b'.repeat(40) },
		{ deploy_rehearsal_required: 'true' },
	]) {
		expect(
			classifyValidateNeeds(
				{
					...needs,
					static: {
						result: 'success',
						outputs: { ...needs.static.outputs, ...change },
					},
				},
				pr,
			).verdict,
		).toBe('fail')
	}
	expect(
		classifyValidateNeeds({ ...needs, checks: undefined }, pr).verdict,
	).toBe('fail')
	expect(
		classifyValidateNeeds(
			{
				...needs,
				tested_tree: { result: 'success', outputs: { skip: 'false' } },
			},
			pr,
		).verdict,
	).toBe('fail')
	needs.static.outputs!.deploy_rehearsal_required = 'true'
	needs.deploy_rehearsal = { result: 'success' }
	const result = classifyValidateNeeds(needs, pr)
	expect(result.verdict).toBe('pass')
	expect(renderVerdict(result).summary).toContain('GitHub tests were skipped')
	expect(renderVerdict(result).summary).not.toContain('All checks passed')
})

test('signed checks keep the release build, skew validation, upload and required gate', () => {
	const tree = 'b'.repeat(40)
	const context = {
		needs: { tested_tree: { outputs: { builder_tree: tree } } },
		steps: { worker_bundles: { outcome: 'success' } },
	}
	const steps = jobs.static!.steps
	for (const id of [
		'worker_bundles',
		'deploy_rehearsal_filter',
		'worker_skew',
	]) {
		expect(evaluate(steps.find((step) => step.id === id)!.if!, context)).toBe(
			true,
		)
	}
	expect(
		evaluate(
			steps.find((step) =>
				String(step.with?.name).startsWith('worker-release-'),
			)!.if!,
			context,
		),
	).toBe(true)
	const independent = steps.find((step) => step.run === 'pnpm run docs:check')!
	expect(evaluate(independent.if!, context)).toBe(false)
	expect(
		evaluate(independent.if!, { needs: { tested_tree: { outputs: {} } } }),
	).toBe(true)
	const needs: Needs = Object.fromEntries(
		(jobs.validate!.needs as Array<string>).map((id) => [
			id,
			{ result: 'skipped' },
		]),
	)
	needs.tested_tree = {
		result: 'success',
		outputs: { builder_tree: tree, skip: 'false' },
	}
	needs.static = {
		result: 'success',
		outputs: {
			release_tree: tree,
			skew_checked_base: 'true',
			deploy_rehearsal_required: 'false',
		},
	}
	const pr = { event: 'pull_request', isForkPr: false }
	expect(classifyValidateNeeds(needs, pr).verdict).toBe('pass')
	for (const options of [
		{ event: 'push' },
		{ ...pr, nightly: true },
		{ ...pr, isForkPr: true },
	]) {
		expect(classifyValidateNeeds(needs, options).verdict).toBe('fail')
	}
	for (const job of [...Object.keys(needs), 'new_job']) {
		const failed = { ...needs, [job]: { ...needs[job], result: 'failure' } }
		expect(classifyValidateNeeds(failed, pr).verdict).toBe('fail')
	}
	expect(
		classifyValidateNeeds({ ...needs, workers: undefined }, pr).verdict,
	).toBe('fail')
	expect(
		classifyValidateNeeds(
			{
				...needs,
				tested_tree: { result: 'success', outputs: { skip: 'false' } },
			},
			pr,
		).verdict,
	).toBe('fail')
	for (const changes of [
		{ release_tree: 'a'.repeat(40) },
		{ release_tree: '' },
		{ skew_checked_base: '' },
		{ deploy_rehearsal_required: 'true' },
	]) {
		const invalid = {
			...needs,
			static: {
				result: 'success',
				outputs: { ...needs.static.outputs, ...changes },
			},
		}
		expect(classifyValidateNeeds(invalid, pr).verdict).toBe('fail')
	}
})

test('platform checks ignore the previous PR head but keep push and queue bases', () => {
	const base = jobs.tested_tree!.steps.find((step) => step.id === 'paths')!.env!
		.EVENT_BASE!
	const event = { before: 'previous-head', action: 'synchronize' }
	expect(
		evaluate(base, { github: { event_name: 'pull_request', event } }),
	).toBe('')
	expect(evaluate(base, { github: { event_name: 'push', event } })).toBe(
		'previous-head',
	)
	expect(
		evaluate(base, {
			github: {
				event_name: 'merge_group',
				event: { merge_group: { base_sha: 'queue-base' } },
			},
		}),
	).toBe('queue-base')
})

test('PR skew and migration checks use the base of the checked-out merge tree', () => {
	for (const id of ['static', 'node']) {
		const base = jobs[id]!.steps.find(
			(step) => step.name === 'Resolve validation base',
		)
		const result = spawnSync(
			'bash',
			['-c', base!.run!.replace('>> "$GITHUB_ENV"', '')],
			{
				encoding: 'utf8',
				env: {
					...process.env,
					EVENT_BASE: 'stale-event-base',
					GITHUB_EVENT_NAME: 'pull_request',
				},
			},
		)
		const parent = spawnSync('git', ['rev-parse', 'HEAD^1'], {
			encoding: 'utf8',
		})
		expect(result.status).toBe(0)
		expect(result.stdout.trim()).toBe(
			`MIGRATION_VALIDATION_BASE=${parent.stdout.trim()}`,
		)
	}
	expect(
		jobs.static!.steps.find((step) => step.id === 'worker_skew')!.run,
	).toContain('base="${MIGRATION_VALIDATION_BASE:-}"')
	// The released sign-in client must come from origin/main, so the
	// compatibility check must run in a checkout with that history.
	const checkout = jobs.static!.steps.find((s) =>
		s.uses?.startsWith('actions/checkout@'),
	)
	expect(checkout?.with?.['fetch-depth']).toBe(0)
	const contract = jobs.static!.steps.find(
		(s) => s.uses === './.github/actions/desktop-signin-contract',
	)
	for (const event_name of ['pull_request', 'merge_group'])
		expect(evaluate(contract!.if!, { github: { event_name } })).toBe(true)
})

test('Playwright merges cached and fresh reports against the same test directory', () => {
	const merge = jobs.e2e_report!.steps.find((step) =>
		step.run?.includes('playwright merge-reports'),
	)
	expect(merge?.run).toMatch(
		/playwright merge-reports .*--config (?:\.\/)?playwright\.config\.ts\b/,
	)
})

test('every verification job reaches the required gate and a failed job blocks it', () => {
	const gate = jobs.validate!
	const dependencies = Object.keys(jobs).filter(
		(id) => id !== 'validate' && id !== 'e2e_report',
	)
	expect(gate.needs).toEqual(expect.arrayContaining(dependencies))
	expect(gate.needs).not.toContain('e2e_report')
	expect(jobs.e2e_report!.if).toContain("needs.e2e.result == 'failure'")
	expect(gate.steps.find((step) => step.id === 'passed')!.run).toBe(
		'node tools/ci/validate-gate-verdict.ts',
	)
	const needs: Needs = Object.fromEntries(
		dependencies.map((id) => [id, { result: 'success' }]),
	)
	needs.static!.outputs = { deploy_rehearsal_required: 'true' }
	needs.cli!.outputs = { dev_runtime: 'success' }
	needs.workers!.outputs = Object.fromEntries(
		shardIndexes(jobs.workers!).map((shard) => [`outcome_${shard}`, 'pass']),
	)
	needs.workers_retry = { result: 'skipped' }
	needs.host_commands_macos_fallback = { result: 'skipped' }
	const pr = { event: 'pull_request' }
	expect(classifyValidateNeeds(needs, pr).verdict).toBe('pass')
	for (const job of dependencies) {
		const failed = { ...needs, [job]: { ...needs[job], result: 'failure' } }
		expect(classifyValidateNeeds(failed, pr).verdict).toBe('fail')
	}
})

test('the unit matrices cover all shards, including an explicit outcome per Workers shard', () => {
	for (const [id, variable] of [
		['node', 'NODE_TEST_SHARD'],
		['workers', 'WORKERS_TEST_SHARD'],
	] as const) {
		const job = jobs[id]!
		const shards = shardIndexes(job)
		expect(shards).toEqual(
			Array.from({ length: shards.length }, (_, i) => i + 1),
		)
		expect(job.strategy!['fail-fast']).toBe(false)
		expect(
			job.env![variable]!.replace(
				'${{ strategy.job-total }}',
				String(shards.length),
			),
		).toBe(`\${{ matrix.shard }}/${shards.length}`)
		expect(
			job.steps.some(
				(step) => step.run === `node tools/ci/run-unit-job.ts ${id}`,
			),
		).toBe(true)
	}
	for (const job of [jobs.workers!, jobs.workers_retry!]) {
		expect(job.steps.find((step) => step.id === 'attempt')!.run).toBe(
			'node tools/ci/run-unit-job.ts workers',
		)
		for (const shard of shardIndexes(jobs.workers!)) {
			expect(job.outputs![`outcome_${shard}`]).toBe(
				`\${{ steps.attempt.outputs.outcome_${shard} }}`,
			)
		}
	}
	expect(jobs.workers_retry!.env!.WORKERS_TEST_SHARD).toBe(
		jobs.workers!.env!.WORKERS_TEST_SHARD,
	)
})

test.each([
	[0, 1, false, 'pass', 0],
	[1, 1, false, 'fail', 1],
	[124, 1, false, 'fail', 124],
	[137, 749, false, 'fail', 137],
	[137, 750, false, 'timeout', 0],
	[124, 750, false, 'timeout', 0],
	[124, 750, true, 'timeout', 124],
	[137, 810, true, 'timeout', 137],
	['SIGKILL', 749, false, 'fail', 137],
	['SIGKILL', 810, false, 'timeout', 0],
	['SIGKILL', 810, true, 'timeout', 137],
	['SIGTERM', 810, false, 'fail', 1],
] as const)(
	'Workers exit %s after %is on retry=%s reports %s',
	(status, seconds, retry, outcome, exitCode) => {
		const result = unitJobResult({
			suite: 'workers',
			status: typeof status === 'number' ? status : null,
			signal: typeof status === 'string' ? status : null,
			elapsed: seconds + 30,
			attemptSeconds: seconds,
			timeoutSeconds: 750,
			retry,
			event: 'pull_request',
		})
		expect(result).toMatchObject({ outcome, exitCode })
	},
)

test.each([
	['node', 700, 840],
	['workers', 620, 780],
] as const)(
	'%s enforces the hard limit only on PRs and merge groups',
	(suite, watch, limit) => {
		const check = (elapsed: number, event = 'pull_request') =>
			unitJobResult({
				suite,
				status: 0,
				elapsed,
				attemptSeconds: elapsed - 30,
				timeoutSeconds: limit - 30,
				retry: false,
				event,
			})
		expect(check(watch).message).toBe('')
		expect(check(watch + 1).message).toContain('watch')
		expect(check(limit).exitCode).toBe(0)
		expect(check(limit + 1).exitCode).toBe(1)
		expect(check(limit + 1, 'merge_group').exitCode).toBe(1)
		expect(check(limit + 1, 'push').exitCode).toBe(0)
	},
)

test('Nightly can start every nested job even when its condition will be false', () => {
	const nightly = workflow('nightly-validate')
	expect(nightly.permissions).toEqual({ contents: 'read' })
	for (const id of ['suite', 'windows_arm']) {
		const caller = nightly.jobs[id]!
		const allowed = caller.permissions ?? nightly.permissions
		const file = caller.uses!.match(/^\.\/\.github\/workflows\/(.+)\.yml$/)
		const called = workflow(file![1]!)
		expect(called.permissions).toEqual({ contents: 'read' })
		for (const [job, nested] of Object.entries(called.jobs)) {
			const required = nested.permissions ?? called.permissions
			for (const [scope, level] of Object.entries(required)) {
				if (level === 'none') continue
				expect(
					allowed[scope],
					`${id} must allow ${job} to request ${scope}: ${level}`,
				).toBeOneOf([level, 'write'])
			}
		}
	}
})

test.each([
	['deploy', 'candidate_probe'],
	['validate', 'rehearse'],
	['worker-release-rehearsal', 'Exercise the candidate-only release path'],
])(
	'only the real candidate step in %s emits release metrics',
	(file, expected) => {
		const config = workflow(file)
		expect(config.env?.KODY_RELEASE_TIMING).toBeUndefined()
		const timed = []
		for (const job of Object.values(config.jobs)) {
			expect(job.env?.KODY_RELEASE_TIMING).toBeUndefined()
			for (const step of job.steps ?? [])
				if (step.env?.KODY_RELEASE_TIMING === '1')
					timed.push(step.id ?? step.name)
		}
		expect(timed).toEqual([expected])
	},
)

test('only a trusted PR can use the rehearsal write permission', () => {
	const repository = 'kody-hq/kody'
	const rehearsal = jobs.deploy_rehearsal!
	expect(workflow('validate').permissions.contents).toBe('read')
	expect(rehearsal.permissions?.contents).toBe('write')
	const needs = {
		tested_tree: { result: 'success', outputs: { skip: 'false' } },
		static: {
			result: 'success',
			outputs: { deploy_rehearsal_required: 'true' },
		},
	}
	function selected(event: string, fork = false) {
		const github = {
			repository,
			event_name: event,
			event: {
				pull_request: {
					draft: false,
					head: { repo: { full_name: repository, fork }, ref: 'feature' },
				},
			},
		}
		return evaluate(rehearsal.if!, { github, needs })
	}
	expect(selected('pull_request')).toBe(true)
	expect(selected('pull_request', true)).toBe(false)
	expect(selected('schedule')).toBe(false)
	expect(selected('workflow_dispatch')).toBe(false)
})

test('native coverage uses the CLI install on Linux and Windows and an alternate macOS pool only on abandonment', () => {
	expect(
		jobs.cli!.steps.some((step) => step.run === 'pnpm run cli:validate'),
	).toBe(true)
	const mac = jobs.host_commands_macos!
	const fallback = jobs.host_commands_macos_fallback!
	expect(fallback.if).toContain(
		"needs.host_commands_macos.result == 'abandoned'",
	)
	expect(fallback['runs-on']).not.toEqual(mac['runs-on'])
	expect(
		mac.steps.some((step) => step.uses === './.github/actions/host-commands'),
	).toBe(true)
	expect(fallback.steps).toEqual(mac.steps)
	const macCli = mac.steps.find((step) => step.id === 'mac_cli')!
	expect(macCli.run).toBe(
		'node tools/targeted-tests.ts cli test/command-sandbox.test.ts test/local-publish-build.test.ts',
	)
	for (const nightly of [true, false, undefined]) {
		expect(evaluate(macCli.if!, { inputs: { nightly } })).toBe(nightly === true)
	}
	const arm = workflow('windows-arm-main')
	expect(Object.keys(arm.on).sort()).toEqual([
		'workflow_call',
		'workflow_dispatch',
	])
	for (const job of [jobs.cli_windows!, arm.jobs.cli!]) {
		expect(
			job.steps.some((step) => step.uses === './.github/actions/cli-windows'),
		).toBe(true)
	}
	const win = readFileSync(
		new URL('../../.github/actions/cli-windows/action.yml', import.meta.url),
		'utf8',
	)
	expect(win).toContain('test/execution-context.test.ts')
})

test('Nightly freezes on a failed gate or Windows Arm suite', () => {
	const nightly = workflow('nightly-validate')
	expect(nightly.on.schedule).toBeDefined()
	expect(nightly.jobs.suite!.uses).toBe('./.github/workflows/validate.yml')
	expect(nightly.jobs.windows_arm!.uses).toBe(
		'./.github/workflows/windows-arm-main.yml',
	)
	expect(jobs.validate!.outputs?.gate_outcome).toBe(
		'${{ steps.passed.outcome }}',
	)
	expect(workflow('validate').on.workflow_call).toMatchObject({
		outputs: {
			gate_outcome: { value: '${{ jobs.validate.outputs.gate_outcome }}' },
		},
	})
	const github = { repository: 'kody-hq/kody', ref: 'refs/heads/main' }
	for (const [gate_outcome, result, freeze] of [
		['success', 'success', false],
		['failure', 'success', true],
		['', 'success', true],
		['success', 'failure', true],
	] as const) {
		const needs = {
			suite: { outputs: { gate_outcome } },
			windows_arm: { result },
		}
		expect(evaluate(nightly.jobs.freeze!.if!, { github, needs })).toBe(freeze)
	}
	expect(nightly.jobs.freeze!.needs).toEqual(['suite', 'windows_arm'])
	expect(nightly.jobs.freeze!.permissions).toEqual({
		actions: 'read',
		contents: 'write',
	})
	expect(nightly.jobs.freeze!.steps).toContainEqual(
		expect.objectContaining({
			run: 'node tools/ci/production-merge-freeze.ts set-nightly',
			env: {
				GITHUB_TOKEN: '${{ github.token }}',
				WINDOWS_ARM_RESULT: '${{ needs.windows_arm.result }}',
			},
		}),
	)
})

test('the no-runner marker is emitted only by the failed nightly verdict with the explicit output', () => {
	const steps = jobs.validate!.steps
	const marker = steps.find(
		(step) => step.name === 'Record nightly macOS runner unavailability',
	)
	expect(steps.indexOf(marker!)).toBeGreaterThan(
		steps.findIndex((step) => step.id === 'passed'),
	)
	for (const [nightly, output, failed, emitted] of [
		[true, 'true', true, true],
		[true, undefined, true, false],
		[false, 'true', true, false],
		[true, 'true', false, false],
	] as const) {
		expect(
			evaluate(
				marker!.if!,
				{
					inputs: { nightly },
					steps: { passed: { outputs: { macos_unassigned_only: output } } },
				},
				failed,
			),
		).toBe(emitted)
	}
})

test('manual Deploy builds the CLI before lookup even after a cached install', () => {
	const steps = workflow('deploy').jobs.deploy!.steps
	const install = steps.findIndex(
		(s) => s.uses === './.github/actions/pnpm-install',
	)
	const build = steps.findIndex((s) =>
		s.run?.includes('pnpm --filter @kodycodes/cli run build'),
	)
	const lookup = steps.findIndex((s) =>
		s.run?.includes('node packages/cli/dist/bin.js'),
	)
	expect(install).toBeGreaterThanOrEqual(0)
	expect(build).toBeGreaterThan(install)
	expect(build).toBeLessThan(lookup)
	expect(steps[build]!.run).toContain('if [[ ! -f packages/cli/dist/bin.js ]]')
	const needsCli = (event: string, id: string, deploy = 'true') =>
		evaluate(steps[build]!.if!, {
			github: { event_name: event },
			steps: { sha_guard: { outputs: { should_deploy: deploy } } },
			inputs: { validate_run_id: id },
		})
	expect(needsCli('workflow_dispatch', '')).toBe(true)
	expect(needsCli('workflow_dispatch', '123')).toBe(false)
	expect(needsCli('workflow_dispatch', '', 'false')).toBe(false)
	expect(needsCli('workflow_run', '')).toBe(false)
})

test('only same-repo PRs can stamp a tree and deploy rechecks the freeze before the release', () => {
	const steps = jobs.validate!.steps
	expect(
		steps.find((step) => step.run === 'node tools/ci/tested-tree.ts stamp')!.if,
	).toContain(
		'github.event.pull_request.head.repo.full_name == github.repository',
	)
	expect(
		steps.find(
			(step) => step.run === 'node tools/ci/tested-tree.ts stamp-queue',
		),
	).toBeDefined()
	expect(
		steps.find(
			(step) => step.run === 'node tools/ci/production-merge-freeze.ts check',
		),
	).toBeDefined()
	const deploy = workflow('deploy').jobs.deploy!.steps
	const wait = deploy.findIndex(
		(step) => step.with?.['wait-for-release'] === 'true',
	)
	expect(wait).toBeGreaterThan(-1)
	expect(deploy[wait + 1]).toMatchObject({
		if: "steps.sha_guard.outputs.deploy_main == 'true'",
		run: 'node tools/ci/production-merge-freeze.ts check',
	})
	expect(deploy[wait + 2]?.name).toBe('Resolve tested Worker bundle')
})

test.each([
	[0, false],
	[1, false],
	[0, true],
	[2, true],
] as const)(
	'lint keeps exit %i and annotations when summary failure is %s',
	(status, brokenReporter) => {
		using directory = mkdtempDisposableSync(join(tmpdir(), 'lint-report-'))
		const summary = join(directory.path, 'summary')
		const annotation =
			'::warning file=app.ts,line=1,col=2,title=no-debugger::app.ts:1:2: Unexpected debugger'
		const lint = jobs.checks!.steps.find((step) => step.name === '🔍 Lint')!
		const script = [
			'pnpm() { echo "$ANNOTATION"; return "$LINT_STATUS"; }',
			brokenReporter ? 'node() { return 134; }' : '',
			lint.run,
		].join('\n')
		const result = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
			encoding: 'utf8',
			env: {
				...process.env,
				ANNOTATION: annotation,
				LINT_STATUS: String(status),
				GITHUB_STEP_SUMMARY: summary,
			},
		})
		expect(result.status).toBe(status)
		expect(result.stdout.split('\n')).toContain(annotation)
		if (brokenReporter) {
			expect(result.stdout).toContain('::warning::Could not summarize')
		} else {
			expect(readFileSync(summary, 'utf8')).toContain('warning `no-debugger`')
		}
	},
)

test('browser jobs run the full CI checks and keep their diagnostics', () => {
	for (const [job, script] of [
		[jobs.e2e!, 'test:e2e:run'],
		[jobs.ui_verify!, 'ui:verify'],
	] as const) {
		expect(
			job.steps.some(
				(step) =>
					step.run === `bash tools/ci/run-browser-tests.sh pnpm run ${script}`,
			),
		).toBe(true)
		expect(
			job.steps.some(
				(step) =>
					step.uses?.startsWith('actions/upload-artifact@') &&
					step.if === '${{ !cancelled() }}',
			),
		).toBe(true)
	}
})

test.each([
	['assertion failed', 7, 1],
	['E2eWebServerDeadError', 7, 2],
	['Process from config.webServer was not able to start', 7, 2],
	['E2eWebServerDeadError', 0, 1],
] as const)(
	'browser suite reporting %s with exit %i runs %i time(s)',
	(message, status, attempts) => {
		const result = spawnSync(
			'bash',
			[
				'tools/ci/run-browser-tests.sh',
				'bash',
				'-c',
				'echo "$1" >&2; exit "$2"',
				'suite',
				message,
				String(status),
			],
			{ encoding: 'utf8' },
		)
		expect(result.status).toBe(status)
		expect((result.stdout + result.stderr).split(message)).toHaveLength(
			attempts + 1,
		)
	},
)
