import { errorCauseChainIncludes } from '@kody-internal/shared/error-message.ts'
import { executeResourceLimitAdvice } from '@kody-internal/shared/execute-resource-limit.ts'

/**
 * A dynamic worker RPC (execute `evaluate`, package app `fetch`) rejects with
 * this platform string when the isolate running the owner's code, not the
 * host, runs past its CPU limit. A host Worker over its own limit is
 * terminated instead of rejecting a promise, so a rejected sandbox RPC is
 * always the sandbox. Anchored so wrapped rethrows keep reaching Sentry.
 */
const sandboxCpuLimitPlatformMessagePattern =
	/^(?:Error: )?Worker exceeded CPU time limit\.?$/

const sandboxMemoryLimitPlatformMessagePattern =
	/^(?:Error: )?Worker exceeded memory limit\.?$/

export const sandboxCpuLimitExecutionMessage =
	'Execution exceeded the per-run CPU time limit and was stopped. Avoid heavy hashing, encoding, or parsing loops. ' +
	executeResourceLimitAdvice

export const sandboxMemoryLimitExecutionMessage =
	'Execution exceeded the per-run memory limit and was stopped. Stream large data instead of buffering it. ' +
	executeResourceLimitAdvice

export function isSandboxCpuLimitError(error: unknown) {
	return errorCauseChainIncludes(error, (message) =>
		sandboxCpuLimitPlatformMessagePattern.test(message),
	)
}

export function isSandboxMemoryLimitError(error: unknown) {
	return errorCauseChainIncludes(error, (message) =>
		sandboxMemoryLimitPlatformMessagePattern.test(message),
	)
}
