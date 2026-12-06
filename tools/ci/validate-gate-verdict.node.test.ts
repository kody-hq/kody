import { expect, test } from 'vitest'
import {
	classifyValidateNeeds,
	deployRehearsalForkPrDetail,
	deployRehearsalNotRequiredDetail,
	macosOnMainDetail,
	renderVerdict,
	type Needs,
} from './validate-gate-verdict.ts'

const success = { result: 'success', outputs: {} }

function needs(overrides: Needs = {}): Needs {
	return {
		tested_tree: { result: 'success', outputs: { skip: 'false' } },
		static: success,
		node: success,
		workers: {
			result: 'success',
			outputs: { outcome_1: 'pass', outcome_2: 'pass', outcome_3: 'pass' },
		},
		workers_retry: { result: 'skipped', outputs: {} },
		mcp: success,
		e2e: success,
		ui_verify: success,
		cli: success,
		cli_windows: success,
		dev_runtime: success,
		host_commands: success,
		host_commands_macos: success,
		host_commands_macos_fallback: { result: 'skipped', outputs: {} },
		deploy_rehearsal: { result: 'skipped', outputs: {} },
		...overrides,
	}
}

test('passes when every job succeeds', () => {
	const result = classifyValidateNeeds(needs())
	expect(result.verdict).toBe('pass')
	expect(renderVerdict(result).annotations).toEqual([])
})

test.each(['failure', 'cancelled', 'skipped'])(
	'E2E matrix result %s prevents the gate from passing',
	(result) => {
		expect(classifyValidateNeeds(needs({ e2e: { result } })).verdict).toBe(
			'fail',
		)
	},
)

test.each(['failure', 'cancelled', 'skipped'])(
	'UI Verify matrix result %s prevents the gate from passing',
	(result) => {
		expect(
			classifyValidateNeeds(needs({ ui_verify: { result } })).verdict,
		).toBe('fail')
	},
)

test('a never-assigned macos-15 job passes only when the Intel fallback runs and passes', () => {
	const recovered = classifyValidateNeeds(
		needs({
			host_commands_macos: { result: 'abandoned' },
			host_commands_macos_fallback: { result: 'success' },
		}),
	)
	expect(recovered.verdict).toBe('pass')
	expect(renderVerdict(recovered).annotations).toEqual([
		'::notice title=Recovered: host_commands_macos::macos-15 never assigned a runner; passed on macos-15-intel',
	])

	const noRunner = classifyValidateNeeds(
		needs({
			host_commands_macos: { result: 'abandoned' },
			host_commands_macos_fallback: { result: 'abandoned' },
		}),
	)
	expect(noRunner.verdict).toBe('infra')
	expect(renderVerdict(noRunner).annotations[0]).toMatch(
		/^::error title=CI infrastructure, not a code failure: host_commands_macos::/,
	)

	const fallbackFailed = classifyValidateNeeds(
		needs({
			host_commands_macos: { result: 'abandoned' },
			host_commands_macos_fallback: { result: 'failure' },
		}),
	)
	expect(fallbackFailed.verdict).toBe('fail')
})

test('a macOS job that ran and failed or timed out is a failure, not infra', () => {
	for (const result of ['failure', 'cancelled', 'skipped']) {
		expect(
			classifyValidateNeeds(needs({ host_commands_macos: { result } })).verdict,
		).toBe('fail')
	}
})

test('main runs skip both macOS jobs without failing the gate', () => {
	const skippedOnMain = needs({
		host_commands_macos: { result: 'skipped' },
		host_commands_macos_fallback: { result: 'skipped' },
	})
	const main = classifyValidateNeeds(skippedOnMain, { event: 'push' })
	expect(main.verdict).toBe('pass')
	expect(renderVerdict(main).annotations).toEqual([
		`::notice title=Not gating deploy: host_commands_macos::${macosOnMainDetail}`,
	])
	expect(
		classifyValidateNeeds(skippedOnMain, {
			event: 'workflow_dispatch',
			ref: 'refs/heads/main',
		}).verdict,
	).toBe('pass')
	for (const event of ['pull_request', 'merge_group', 'workflow_dispatch']) {
		expect(
			classifyValidateNeeds(skippedOnMain, {
				event,
				ref: 'refs/heads/feature',
			}).verdict,
		).toBe('fail')
	}
	for (const result of ['failure', 'cancelled']) {
		expect(
			classifyValidateNeeds(needs({ host_commands_macos: { result } }), {
				event: 'push',
			}).verdict,
		).toBe('fail')
	}
	expect(
		classifyValidateNeeds(
			needs({
				host_commands_macos: { result: 'abandoned' },
				host_commands_macos_fallback: { result: 'skipped' },
			}),
			{ event: 'push' },
		).verdict,
	).toBe('fail')
})

test('skipped is never a pass outside the reused-tree path', () => {
	expect(
		classifyValidateNeeds(needs({ static: { result: 'skipped' } })).verdict,
	).toBe('fail')
})

test('allows expected platform skips only on PRs, not queue or nightly runs', () => {
	const skipped = needs({
		tested_tree: {
			result: 'success',
			outputs: { windows: 'false', dev_runtime: 'false' },
		},
		cli_windows: { result: 'skipped' },
		dev_runtime: { result: 'skipped' },
	})
	expect(
		classifyValidateNeeds(skipped, { event: 'pull_request' }).verdict,
	).toBe('pass')
	expect(classifyValidateNeeds(skipped, { event: 'merge_group' }).verdict).toBe(
		'fail',
	)
	expect(
		classifyValidateNeeds(skipped, { event: 'schedule', nightly: true })
			.verdict,
	).toBe('fail')
	expect(
		classifyValidateNeeds(
			{ ...skipped, tested_tree: { result: 'failure' } },
			{ event: 'pull_request' },
		).verdict,
	).toBe('fail')
})

test('an abandoned job elsewhere is infra, but a real failure still wins', () => {
	expect(
		classifyValidateNeeds(needs({ host_commands: { result: 'abandoned' } }))
			.verdict,
	).toBe('infra')
	expect(
		classifyValidateNeeds(
			needs({
				host_commands: { result: 'abandoned' },
				cli: { result: 'failure' },
			}),
		).verdict,
	).toBe('fail')
})

test('a Workers shard that hit the budget passes only on its fresh-runner retry', () => {
	const timedOut = {
		result: 'failure',
		outputs: { outcome_1: 'timeout', outcome_2: 'pass', outcome_3: 'pass' },
	}
	expect(
		classifyValidateNeeds(
			needs({
				workers: timedOut,
				workers_retry: { result: 'success', outputs: { outcome_1: 'pass' } },
			}),
		).verdict,
	).toBe('pass')
	expect(
		classifyValidateNeeds(
			needs({
				workers: timedOut,
				workers_retry: { result: 'failure', outputs: { outcome_1: 'timeout' } },
			}),
		).verdict,
	).toBe('fail')
	expect(
		classifyValidateNeeds(
			needs({
				workers: timedOut,
				workers_retry: { result: 'abandoned', outputs: {} },
			}),
		).verdict,
	).toBe('infra')
})

test('Workers assertion failures never pass through the retry', () => {
	expect(
		classifyValidateNeeds(
			needs({
				workers: {
					result: 'failure',
					outputs: { outcome_1: 'fail', outcome_2: 'pass', outcome_3: 'pass' },
				},
				workers_retry: { result: 'success', outputs: { outcome_1: 'pass' } },
			}),
		).verdict,
	).toBe('fail')
})

test('fails closed when a Workers shard reports no outcome', () => {
	const result = classifyValidateNeeds(
		needs({ workers: { result: 'success', outputs: { outcome_1: 'pass' } } }),
	)
	expect(result.verdict).toBe('fail')
	expect(result.jobs.find((job) => job.job === 'workers 2/3')?.detail).toBe(
		'no outcome reported (workers=success)',
	)
})

test('deploy_rehearsal is skipped quietly when not required and required on deploy-path PRs', () => {
	const ordinary = classifyValidateNeeds(
		needs({
			static: {
				result: 'success',
				outputs: { deploy_rehearsal_required: 'false' },
			},
			deploy_rehearsal: { result: 'skipped', outputs: {} },
		}),
		{ event: 'pull_request' },
	)
	expect(ordinary.verdict).toBe('pass')
	expect(
		ordinary.jobs.find((job) => job.job === 'deploy_rehearsal')?.detail,
	).toBe(deployRehearsalNotRequiredDetail)
	expect(renderVerdict(ordinary).annotations).toEqual([])

	const requiredStatic = {
		result: 'success',
		outputs: { deploy_rehearsal_required: 'true' },
	}
	expect(
		classifyValidateNeeds(
			needs({
				static: requiredStatic,
				deploy_rehearsal: { result: 'success', outputs: {} },
			}),
			{ event: 'pull_request', isForkPr: false },
		).verdict,
	).toBe('pass')

	for (const result of ['failure', 'cancelled', 'skipped']) {
		expect(
			classifyValidateNeeds(
				needs({
					static: requiredStatic,
					deploy_rehearsal: { result, outputs: {} },
				}),
				{ event: 'pull_request', isForkPr: false },
			).verdict,
		).toBe('fail')
	}

	expect(
		classifyValidateNeeds(
			needs({
				static: requiredStatic,
				deploy_rehearsal: { result: 'abandoned', outputs: {} },
			}),
			{ event: 'pull_request', isForkPr: false },
		).verdict,
	).toBe('infra')

	const forkPr = classifyValidateNeeds(
		needs({
			static: requiredStatic,
			deploy_rehearsal: { result: 'skipped', outputs: {} },
		}),
		{ event: 'pull_request', isForkPr: true },
	)
	expect(forkPr.verdict).toBe('pass')
	expect(renderVerdict(forkPr).annotations).toEqual([
		`::notice title=Not gating fork PR: deploy_rehearsal::${deployRehearsalForkPrDetail}`,
	])
})
