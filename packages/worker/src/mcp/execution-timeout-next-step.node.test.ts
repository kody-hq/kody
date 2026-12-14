import { expect, test } from 'vitest'
import {
	contextRunCancelledSummary,
	createExecutionTimedOutNextStep,
	workflowStepContextPendingMessage,
} from './execution-timeout-next-step.ts'

test('cloud timeouts include the sandbox budget and workflow recovery commands', () => {
	const guidance = createExecutionTimedOutNextStep(90_000)
	expect(guidance).toContain('sandbox')
	expect(guidance).toContain('90s')
	expect(guidance).toContain('retrying the identical call will time out again')
	expect(guidance).toContain("import { workflows } from 'kody:runtime'")
	expect(guidance).toContain('workflows.create({ code, params })')
	expect(guidance).toContain('workflowRunList')
	expect(guidance).toMatch(/split/i)
})

test('a hop-bound context deadline cancel names the hops and says to make fewer calls, not to use a workflow', () => {
	const summary = contextRunCancelledSummary({
		reason: 'deadline',
		timeoutMs: 300_000,
		timing: { hopCount: 280, hopMs: 241_500, executeMs: 299_800 },
	})
	expect(summary).toContain('deadline')
	expect(summary).toContain('300s')
	expect(summary).toContain('280 kody.* calls')
	expect(summary).toContain('241.5s')
	expect(summary).toMatch(/fewer|batch/i)
	expect(summary).not.toContain('workflows.create')
	expect(summary).not.toContain('kody execute --local')
})

test.each([
	{
		hopCount: 3,
		hopMs: 900,
		executeMs: 299_800,
		explanation: 'Its 3 kody.* calls took only 900ms',
	},
	{
		hopCount: 0,
		hopMs: 0,
		executeMs: 300_000,
		explanation: 'It made no kody.* calls',
	},
])(
	'explains long-running work after $hopCount calls and suggests a workflow',
	({ explanation, ...timing }) => {
		const summary = contextRunCancelledSummary({
			reason: 'deadline',
			timeoutMs: 300_000,
			timing,
		})
		expect(summary).toContain('300s')
		expect(summary).toContain(explanation)
		expect(summary).toContain('workflows.create')
	},
)

test('a context deadline cancel without hop timing never leads with a workflow', () => {
	const summary = contextRunCancelledSummary({
		reason: 'deadline',
		timeoutMs: 90_000,
	})
	expect(summary).toContain('90s')
	expect(summary).toMatch(/fewer|batch/i)
	expect(summary).toMatch(/split/i)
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
	expect(message).toContain('kents-jaguar')
	expect(message).toContain('300s')
	expect(message).toContain('step failed')
	expect(message).toContain('run_123 continues')
	expect(message).toContain('execution_context_result_pending')
	expect(message).toMatch(/split this step/i)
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
