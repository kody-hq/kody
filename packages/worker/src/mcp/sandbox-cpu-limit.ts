import { errorCauseChainIncludes } from '@kody-internal/shared/error-message.ts'

/**
 * A dynamic worker RPC (execute `evaluate`, package app `fetch`) rejects with
 * this platform string when the isolate running the owner's code, not the
 * host, runs past its CPU limit. A host Worker over its own limit is
 * terminated instead of rejecting a promise, so a rejected sandbox RPC is
 * always the sandbox. Anchored so wrapped rethrows keep reaching Sentry.
 */
const sandboxCpuLimitPlatformMessagePattern =
	/^(?:Error: )?Worker exceeded CPU time limit\.?$/

export const sandboxCpuLimitExecutionMessage =
	'Execution exceeded the per-run CPU time limit and was stopped. Do less CPU work in one run: split the work across workflow steps or separate runs, stream large data instead of buffering it, and avoid heavy hashing, encoding, or parsing loops.'

export function isSandboxCpuLimitError(error: unknown) {
	return errorCauseChainIncludes(error, (message) =>
		sandboxCpuLimitPlatformMessagePattern.test(message),
	)
}
