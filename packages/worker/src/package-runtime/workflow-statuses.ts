export const workflowStatusRefreshTtlMs = 30_000

export type WorkflowRunStatus =
	| 'queued'
	| 'running'
	| 'paused'
	| 'waiting'
	| 'waitingForPause'
	| 'unknown'
	| 'complete'
	| 'errored'
	| 'terminated'
	| 'cancelled'

export const activeWorkflowStatusValues = [
	'queued',
	'running',
	'paused',
	'waiting',
	'waitingForPause',
	'unknown',
] as const satisfies ReadonlyArray<WorkflowRunStatus>

export const terminalWorkflowStatusValues = [
	'complete',
	'errored',
	'terminated',
	'cancelled',
] as const satisfies ReadonlyArray<WorkflowRunStatus>

/**
 * Terminal statuses that mean the durable work did not succeed. `complete` is
 * excluded so a finished run can still satisfy same-key replay. Callers that
 * re-dispatch a failed run use this set so cancelled stays aligned with the
 * cancel projection.
 */
/**
 * Inline workflow code throws an error whose message starts with this prefix
 * to fail its step once, without retries, when the outcome is final (for
 * example failed publish checks). The run ends `errored` with the rest of the
 * message as `last_error`, so a same-key retry starts a fresh run.
 */
export const terminalInlineWorkflowErrorPrefix = 'kody-terminal: '

export const deadTerminalWorkflowStatusValues = [
	'errored',
	'terminated',
	'cancelled',
] as const satisfies ReadonlyArray<WorkflowRunStatus>

export type DeadTerminalWorkflowStatus =
	(typeof deadTerminalWorkflowStatusValues)[number]

export function isDeadTerminalWorkflowStatus(
	status: string | null | undefined,
): status is DeadTerminalWorkflowStatus {
	return (
		status != null &&
		(deadTerminalWorkflowStatusValues as ReadonlyArray<string>).includes(status)
	)
}

/** Retry fields shown with a run: a hint only on a run that ended failed. */
export function workflowRunRetry(run: {
	status: string | null
	retryHint: string | null
}): { retryable: boolean; retry_hint: string | null } {
	const retryHint = isDeadTerminalWorkflowStatus(run.status)
		? run.retryHint
		: null
	return { retryable: retryHint !== null, retry_hint: retryHint }
}
