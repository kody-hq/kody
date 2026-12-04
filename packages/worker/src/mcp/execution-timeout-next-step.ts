/**
 * Next-step copy for a run that used its full execution time budget. Cloud
 * ad hoc execute and execution contexts share the budget formatting; their
 * advice differs because a context's time usually goes to kody.* round trips.
 */
export function formatTimeoutBudget(timeoutMs: number) {
	const seconds = timeoutMs / 1000
	return Number.isInteger(seconds) ? `${seconds}s` : `${timeoutMs}ms`
}

function formatDuration(ms: number) {
	return ms < 1000 ? `${ms}ms` : `${Math.round(ms / 100) / 10}s`
}

/**
 * Cloud execute. It still leads with a durable workflow; execution-context
 * timeouts never use this sentence.
 */
export function createExecutionTimedOutNextStep(
	timedOutAfterMs: number | null,
) {
	const budgetSentence =
		timedOutAfterMs === null
			? 'The sandbox enforces a hard execution time budget (~90s for ad hoc execute), so retrying the identical call will time out again.'
			: `The sandbox enforces a hard execution time budget and this run used its full ${formatTimeoutBudget(timedOutAfterMs)}, so retrying the identical call will time out again.`
	return `${budgetSentence} For genuinely long-running work (batch sweeps, migrations, polling loops), have one short execute call submit a durable workflow — \`import { workflows } from 'kody:runtime'\` then \`workflows.create({ code, params })\` — and inspect progress with \`workflowRunList\`. Otherwise split the work into smaller calls that each finish well within the budget.`
}

/** The daemon's hop timing for a context run, when it reported one. */
export type ContextRunHopTiming = {
	hopCount?: number
	hopMs?: number
	executeMs?: number
	daemonMs?: number
}

function hopBound(timing: ContextRunHopTiming) {
	const wallMs = timing.executeMs || timing.daemonMs || 0
	return (
		(timing.hopCount ?? 0) > 0 &&
		wallMs > 0 &&
		(timing.hopMs ?? 0) * 2 >= wallMs
	)
}

/**
 * Next step for a context run that hit its budget. Each kody.* call from a
 * context is an HTTPS round trip to Kody cloud, so fewer or batched calls is
 * the fix when hops took the time; a workflow is offered only when they did
 * not, and never to a run that already is a workflow step.
 */
export function contextRunTimedOutNextStep(input: {
	timeoutMs?: number | null
	/** The budget (ms) this surface gets on Kody cloud, when it differs from timeoutMs. */
	surfaceTimeoutMs?: number | null
	workflowStep?: boolean
	timing?: ContextRunHopTiming | null
}) {
	const grantOverrodeSurface =
		typeof input.timeoutMs === 'number' &&
		typeof input.surfaceTimeoutMs === 'number' &&
		input.timeoutMs !== input.surfaceTimeoutMs
	const budget =
		typeof input.timeoutMs === 'number'
			? grantOverrodeSurface
				? `This run used its full ${formatTimeoutBudget(input.timeoutMs)} budget (set by this execution context's grant.limits.timeoutMs; Kody cloud gives this surface ${formatTimeoutBudget(input.surfaceTimeoutMs!)}), so retrying the identical call will time out again. Clear grant.limits.timeoutMs (set it to null via executionContextUpdate) to use the surface budget, or raise it.`
				: `This run used its full ${formatTimeoutBudget(input.timeoutMs)} budget, the same as on Kody cloud, so retrying the identical call will time out again.`
			: 'Execution contexts enforce the same time budget as Kody cloud, so retrying the identical call will time out again.'
	const splitStep =
		'split this step into smaller steps or continue the work as a later workflow step'
	const timing = input.timing
	if (timing && typeof timing.hopCount === 'number') {
		const hops = `${timing.hopCount} kody.* call${timing.hopCount === 1 ? '' : 's'}`
		const hopTime = formatDuration(timing.hopMs ?? 0)
		if (hopBound(timing)) {
			return `${budget} ${hops} took ${hopTime} of it: each is an HTTPS round trip from the machine to Kody cloud, where the same calls run in-process. Make fewer kody.* calls or batch them; a workflow will not make them faster.`
		}
		return `${budget} ${timing.hopCount === 0 ? 'It made no kody.* calls' : `Its ${hops} took only ${hopTime}`}, so the work itself is long-running (for example waiting on an external system or a long publish). ${
			input.workflowStep
				? `${splitStep[0]!.toUpperCase()}${splitStep.slice(1)}.`
				: 'Split it into smaller runs; only for work like that, a durable workflow (`workflows.create`) can carry it across steps.'
		}`
	}
	return `${budget} If the run makes many kody.* calls, each is an HTTPS round trip from the machine to Kody cloud (in-process on cloud): make fewer or batch them. Otherwise ${
		input.workflowStep ? splitStep : 'split the work into smaller runs'
	}.`
}

/**
 * A cancelled execution-context run, named for its context when known. Only a
 * deadline cancel adds the budget next step.
 */
export function contextRunCancelledSummary(input: {
	reason: string
	context?: string | null
	timeoutMs?: number | null
	surfaceTimeoutMs?: number | null
	workflowStep?: boolean
	timing?: ContextRunHopTiming | null
}) {
	const summary = `The run${input.context ? ` on ${input.context}` : ''} was cancelled (${input.reason}).`
	if (input.reason !== 'deadline') return summary
	return `${summary} ${contextRunTimedOutNextStep(input)}`
}

/**
 * A workflow step whose context run outlived the step's wait. The run keeps
 * going on the context, so the step fails without a re-run.
 */
export function workflowStepContextPendingMessage(input: {
	context: string
	runId: string
	timeoutMs: number
}) {
	return `${input.context} did not finish this workflow step within its ${formatTimeoutBudget(input.timeoutMs)} budget, so the step failed. The context run ${input.runId} continues in run history (execution_context_result_pending). ${contextRunTimedOutNextStep({ workflowStep: true })}`
}
