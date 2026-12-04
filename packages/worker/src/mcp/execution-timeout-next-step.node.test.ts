import { expect, test } from 'vitest'
import {
	contextRunCancelledSummary,
	createExecutionTimedOutNextStep,
	workflowStepContextPendingMessage,
} from './execution-timeout-next-step.ts'

test('cloud execute timeout copy is unchanged and still leads with a workflow', () => {
	expect(createExecutionTimedOutNextStep(90_000)).toBe(
		"The sandbox enforces a hard execution time budget and this run used its full 90s, so retrying the identical call will time out again. For genuinely long-running work (batch sweeps, migrations, polling loops), have one short execute call submit a durable workflow — `import { workflows } from 'kody:runtime'` then `workflows.create({ code, params })` — and inspect progress with `workflowRunList`. Otherwise split the work into smaller calls that each finish well within the budget.",
	)
})

test('a hop-bound context deadline cancel names the hops and says to make fewer calls, not to use a workflow', () => {
	const summary = contextRunCancelledSummary({
		reason: 'deadline',
		timeoutMs: 300_000,
		timing: { hopCount: 280, hopMs: 241_500, executeMs: 299_800 },
	})
	expect(summary).toBe(
		'The run was cancelled (deadline). This run used its full 300s budget, the same as on Kody cloud, so retrying the identical call will time out again. 280 kody.* calls took 241.5s of it: each is an HTTPS round trip from the machine to Kody cloud, where the same calls run in-process. Make fewer kody.* calls or batch them; a workflow will not make them faster.',
	)
	expect(summary).not.toContain('workflows.create')
	expect(summary).not.toContain('kody execute --local')
})

test('a context deadline cancel that hops did not explain mentions a workflow only for long-running work', () => {
	expect(
		contextRunCancelledSummary({
			reason: 'deadline',
			timeoutMs: 300_000,
			timing: { hopCount: 3, hopMs: 900, executeMs: 299_800 },
		}),
	).toBe(
		'The run was cancelled (deadline). This run used its full 300s budget, the same as on Kody cloud, so retrying the identical call will time out again. Its 3 kody.* calls took only 900ms, so the work itself is long-running (for example waiting on an external system or a long publish). Split it into smaller runs; only for work like that, a durable workflow (`workflows.create`) can carry it across steps.',
	)
})

test('a context deadline cancel with no kody.* calls says so', () => {
	expect(
		contextRunCancelledSummary({
			reason: 'deadline',
			timeoutMs: 300_000,
			timing: { hopCount: 0, hopMs: 0, executeMs: 300_000 },
		}),
	).toBe(
		'The run was cancelled (deadline). This run used its full 300s budget, the same as on Kody cloud, so retrying the identical call will time out again. It made no kody.* calls, so the work itself is long-running (for example waiting on an external system or a long publish). Split it into smaller runs; only for work like that, a durable workflow (`workflows.create`) can carry it across steps.',
	)
})

test('a context deadline cancel without hop timing never leads with a workflow', () => {
	const summary = contextRunCancelledSummary({
		reason: 'deadline',
		timeoutMs: 90_000,
	})
	expect(summary).toBe(
		'The run was cancelled (deadline). This run used its full 90s budget, the same as on Kody cloud, so retrying the identical call will time out again. If the run makes many kody.* calls, each is an HTTPS round trip from the machine to Kody cloud (in-process on cloud): make fewer or batch them. Otherwise split the work into smaller runs.',
	)
	expect(summary).not.toContain('workflow')
})

test('a workflow step deadline cancel never says to create a workflow', () => {
	for (const timing of [
		{ hopCount: 3, hopMs: 900, executeMs: 299_800 },
		{ hopCount: 280, hopMs: 241_500, executeMs: 299_800 },
		undefined,
	]) {
		const summary = contextRunCancelledSummary({
			reason: 'deadline',
			timeoutMs: 300_000,
			workflowStep: true,
			timing,
		})
		expect(summary).not.toContain('workflows.create')
		expect(summary).not.toContain('durable workflow')
	}
	expect(
		contextRunCancelledSummary({
			reason: 'deadline',
			timeoutMs: 300_000,
			workflowStep: true,
			timing: { hopCount: 3, hopMs: 900, executeMs: 299_800 },
		}),
	).toContain(
		'Split this step into smaller steps or continue the work as a later workflow step.',
	)
})

test('a workflow step still running on a context names the budget and says to split the step', () => {
	const message = workflowStepContextPendingMessage({
		context: 'kents-jaguar',
		runId: 'run_123',
		timeoutMs: 300_000,
	})
	expect(message).toBe(
		'kents-jaguar did not finish this workflow step within its 300s budget, so the step failed. The context run run_123 continues in run history (execution_context_result_pending). Execution contexts enforce the same time budget as Kody cloud, so retrying the identical call will time out again. If the run makes many kody.* calls, each is an HTTPS round trip from the machine to Kody cloud (in-process on cloud): make fewer or batch them. Otherwise split this step into smaller steps or continue the work as a later workflow step.',
	)
	expect(message).not.toContain('workflows.create')
	expect(message).not.toContain('kody execute --local')
})

test('a context deadline cancel caused by an explicit grant override names grant.limits.timeoutMs and the cloud surface budget', () => {
	const summary = contextRunCancelledSummary({
		reason: 'deadline',
		timeoutMs: 90_000,
		surfaceTimeoutMs: 300_000,
		workflowStep: true,
		timing: { hopCount: 120, hopMs: 85_000, executeMs: 89_500 },
	})
	expect(summary).toContain('used its full 90s budget')
	expect(summary).toContain('grant.limits.timeoutMs')
	expect(summary).toContain('Kody cloud gives this surface 300s')
	expect(summary).toContain('set it to null via executionContextUpdate')
	expect(summary).not.toContain('the same as on Kody cloud')
})

test('other cancel reasons keep their plain copy', () => {
	for (const reason of ['user_cancelled', 'caller_cancelled', 'revoked']) {
		expect(contextRunCancelledSummary({ reason, timeoutMs: 300_000 })).toBe(
			`The run was cancelled (${reason}).`,
		)
	}
})
