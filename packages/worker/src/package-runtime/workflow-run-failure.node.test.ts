import { expect, test } from 'vitest'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { durableObjectResetRetriesExhaustedMessage } from '#worker/durable-object-reset-retry.ts'
import { wrapArtifactsGitHttpError } from '#worker/repo/artifacts-git-retry.ts'
import {
	failedAfterSideEffectErrorCode,
	type WorkflowRunStatusWrite,
	workflowRunFailureFromEngine,
	workflowRunFailureFromError,
	workflowStatusWriteFromEngine,
} from './workflow-run-failure.ts'
import { workflowRunRetry } from './workflow-statuses.ts'

test('a dead terminal status write has no shape without a failure', () => {
	// @ts-expect-error errored requires a failure
	const errored: WorkflowRunStatusWrite = { status: 'errored' }
	// @ts-expect-error cancelled requires a failure
	const cancelled: WorkflowRunStatusWrite = { status: 'cancelled' }
	const running: WorkflowRunStatusWrite = { status: 'running' }
	expect([errored, cancelled, running]).toHaveLength(3)
})

test('infra failures get a clear message and a retry hint; owner and code failures do not', () => {
	consoleError.mockImplementation(() => {})
	const artifacts = workflowRunFailureFromError({
		error: wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: 'https://example.test/repo.git',
			error: new Error('Network connection lost.'),
		}),
		workflowName: 'packagePublishExternalPush',
	})
	expect(artifacts.message).toMatch(
		/package source could not be read after retries \(network connection lost\)/,
	)
	expect(artifacts.retryHint).toMatch(/Safe to retry: run the same publish/)
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('artifacts-git-unavailable'),
	)

	const wrappedHttp = workflowRunFailureFromError({
		error: wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: 'https://example.test/repo.git',
			error: Object.assign(new Error('HTTP Error: 500'), {
				data: { statusCode: 500 },
			}),
		}),
		workflowName: 'packageCheck',
	})
	expect(wrappedHttp.retryHint).toMatch(/run the check again/)

	const d1 = workflowRunFailureFromError({
		error: new Error('D1_ERROR: Network connection lost.'),
		workflowName: 'packageCheck',
	})
	expect(d1).toEqual({
		message: 'D1_ERROR: Network connection lost.',
		retryHint: expect.stringMatching(/run the check again/),
	})

	expect(
		workflowRunFailureFromError({
			error: new McpCallerError('Publish refused: checks failed.', {
				cause: new Error('D1_ERROR: Network connection lost.'),
			}),
			workflowName: 'packagePublishExternalPush',
		}),
	).toEqual({ message: 'Publish refused: checks failed.', retryHint: null })

	expect(
		workflowRunFailureFromError({
			error: new Error('   '),
			workflowName: 'packageCheck',
		}).message,
	).toBe('Error (no error message was provided)')
})

test('engine-ended runs always carry a reason', () => {
	expect(
		workflowStatusWriteFromEngine({
			status: 'errored',
			engineError: null,
			workflowName: 'packageCheck',
		}),
	).toEqual({
		status: 'errored',
		failure: {
			message: expect.stringContaining('ran out of memory or was evicted'),
			retryHint: expect.stringContaining('run the check again'),
		},
	})
	expect(
		workflowStatusWriteFromEngine({
			status: 'terminated',
			engineError: '',
			workflowName: 'packageCheck',
		}).failure?.message,
	).toBe("Kody's workflow engine terminated the run before it finished.")
	expect(
		workflowRunFailureFromEngine({
			status: 'cancelled',
			engineError: null,
			workflowName: 'packageCheck',
		}),
	).toEqual({
		message: 'The run was cancelled before it finished.',
		retryHint: null,
	})
	expect(
		workflowStatusWriteFromEngine({
			status: 'running',
			engineError: 'ignored',
			workflowName: 'packageCheck',
		}),
	).toEqual({ status: 'running' })
	expect(
		workflowStatusWriteFromEngine({
			status: 'bogus',
			workflowName: 'packageCheck',
		}),
	).toEqual({ status: null })
})

test('the retry hint shows only on a run that ended failed', () => {
	expect(
		workflowRunRetry({ status: 'errored', retryHint: 'Safe to retry.' }),
	).toEqual({ retryable: true, retry_hint: 'Safe to retry.' })
	expect(
		workflowRunRetry({ status: 'complete', retryHint: 'Safe to retry.' }),
	).toEqual({ retryable: false, retry_hint: null })
	expect(workflowRunRetry({ status: 'errored', retryHint: null })).toEqual({
		retryable: false,
		retry_hint: null,
	})
})

test('retry advice follows the failure through wrappers and side effects', () => {
	consoleError.mockImplementation(() => {})
	const reset = new Error(
		'Durable Object storage operation exceeded timeout which caused object to be reset.',
	)
	expect(
		workflowRunFailureFromError({
			error: new Error(
				durableObjectResetRetriesExhaustedMessage({
					operation: 'packagePublishExternalPush',
					attempts: 3,
					context: 'while publishing',
					error: reset,
				}),
			),
			workflowName: 'packagePublishExternalPush',
		}).retryHint,
	).toMatch(/Safe to retry: run the same publish/)

	// A sandbox boundary keeps only the wrapper message, not its cause.
	const flattened = new Error(
		'Artifacts git fetch failed for https://example.test/repo.git: Network connection lost.',
	)
	expect(
		workflowRunFailureFromError({
			error: flattened,
			workflowName: 'packagePublishExternalPush',
		}),
	).toEqual({
		message: expect.stringContaining('network connection lost'),
		retryHint: expect.stringMatching(/Safe to retry: run the same publish/),
	})

	const afterWrite = new Error(
		`${failedAfterSideEffectErrorCode}: this workflow step failed after 1 external write(s), so Kody did not retry it from the start. ${reset.message}`,
		{ cause: reset },
	)
	expect(
		workflowRunFailureFromError({
			error: afterWrite,
			workflowName: 'packagePublishExternalPush',
		}),
	).toEqual({ message: afterWrite.message, retryHint: null })
})
