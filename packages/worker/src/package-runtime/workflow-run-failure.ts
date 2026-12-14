/**
 * Why a workflow run ended without succeeding, and whether starting it again
 * is the fix. Every errored, terminated, or cancelled projection write carries
 * one, so `workflowRunList`, `packageRunResult`, and the CLI always have a
 * reason to show.
 */
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	isDurableObjectResetRetriesExhaustedError,
	isTransientDurableObjectResetError,
} from '#worker/durable-object-reset-retry.ts'
import type { creatingWorkflowProjectionStatus } from '#worker/run-records/workflow-projection.ts'
import {
	ArtifactsGitUnavailableError,
	isArtifactsGitTransientRemapError,
	toArtifactsGitUnavailableError,
} from '#worker/repo/artifacts-git-retry.ts'
import { isRetryableD1LockError } from '@kody-internal/shared/d1-retry.ts'
import {
	getErrorCauseChain,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import { packageCheckWorkflowName } from './package-check-run.constants.ts'
import {
	activeWorkflowStatusValues,
	type DeadTerminalWorkflowStatus,
	isDeadTerminalWorkflowStatus,
	type WorkflowRunStatus,
} from './workflow-statuses.ts'

export type WorkflowRunFailure = {
	/** Non-empty reason the run did not succeed. */
	message: string
	/** How to retry when retrying is the fix; null when it is not. */
	retryHint: string | null
}

/**
 * A status write. A run that ends errored, terminated, or cancelled must say
 * why: the type has no shape for one without a failure.
 */
export type WorkflowRunStatusWrite =
	| {
			status:
				| Exclude<WorkflowRunStatus, DeadTerminalWorkflowStatus>
				| typeof creatingWorkflowProjectionStatus
				| null
			failure?: never
	  }
	| { status: DeadTerminalWorkflowStatus; failure: WorkflowRunFailure }

/** Step error prefix once a step failed after a recorded external write. */
export const failedAfterSideEffectErrorCode = 'failed_after_side_effect'

function workflowRunRetryHint(workflowName: string) {
	if (workflowName === 'packagePublishExternalPush') {
		return 'Safe to retry: run the same publish again (`kody package publish`, or packagePublishExternalPush with the same input).'
	}
	if (workflowName === packageCheckWorkflowName) {
		return 'Safe to retry: run the check again (`kody dev check`, or packageCheck with a new upload).'
	}
	return 'Safe to retry: start the workflow run again.'
}

/** Failure for an error the run caught while executing. */
export function workflowRunFailureFromError(input: {
	error: unknown
	workflowName: string
}): WorkflowRunFailure {
	const { error, workflowName } = input
	const retryHint = workflowRunRetryHint(workflowName)
	if (
		error instanceof ArtifactsGitUnavailableError ||
		isArtifactsGitTransientRemapError(error)
	) {
		return {
			message: toArtifactsGitUnavailableError(error).message,
			retryHint,
		}
	}
	const message = getErrorMessage(error)
	const chain = getErrorCauseChain(error)
	// An owner outcome (a refused publish, a suspended owner) is final, and a
	// step that already wrote out could repeat that write if started again.
	const final = chain.some(
		(entry) =>
			entry instanceof McpCallerError ||
			getErrorMessage(entry).startsWith(failedAfterSideEffectErrorCode),
	)
	const transient =
		!final &&
		(isRetryableD1LockError(error) ||
			isTransientDurableObjectResetError(error) ||
			isDurableObjectResetRetriesExhaustedError(error))
	return { message, retryHint: transient ? retryHint : null }
}

/**
 * Failure for a run the workflow engine ended without the run writing its own
 * end: the run threw before its error handling (an invalid payload), its
 * Worker ran out of memory or was evicted, or it was stopped from outside.
 * These are Kody failures, so retrying is the fix.
 */
export function workflowRunFailureFromEngine(input: {
	status: DeadTerminalWorkflowStatus
	engineError: string | null
	workflowName: string
}): WorkflowRunFailure {
	const engineError = input.engineError?.trim() || null
	if (input.status === 'cancelled') {
		return {
			message: engineError ?? 'The run was cancelled before it finished.',
			retryHint: null,
		}
	}
	const retryHint = workflowRunRetryHint(input.workflowName)
	if (input.status === 'terminated') {
		return {
			message: engineError
				? `Kody's workflow engine terminated the run: ${engineError}`
				: "Kody's workflow engine terminated the run before it finished.",
			retryHint,
		}
	}
	return {
		message: engineError
			? `Kody's workflow engine stopped the run: ${engineError}`
			: "Kody's workflow engine stopped the run without a reason (for example, its Worker ran out of memory or was evicted).",
		retryHint,
	}
}

const writableActiveStatuses: ReadonlySet<string> = new Set([
	...activeWorkflowStatusValues,
	'complete',
])

/** Status write for a status read back from the workflow engine. */
export function workflowStatusWriteFromEngine(input: {
	status: string | null | undefined
	engineError?: string | null
	workflowName: string
}): WorkflowRunStatusWrite {
	const { status } = input
	if (isDeadTerminalWorkflowStatus(status)) {
		return {
			status,
			failure: workflowRunFailureFromEngine({
				status,
				engineError: input.engineError ?? null,
				workflowName: input.workflowName,
			}),
		}
	}
	return {
		status:
			status != null && writableActiveStatuses.has(status)
				? (status as Exclude<WorkflowRunStatus, DeadTerminalWorkflowStatus>)
				: null,
	}
}
