/**
 * Preview `kody context register` hops that failed before a usable HTTP
 * response. Windows GHA has hit a bare `fetch failed` against the preview
 * API after the app-origin session already succeeded; retry register once.
 *
 * `kody context capability add` is idempotent (rewrites the local policy,
 * then reports the full set). Preview D1 blips have returned `Kody storage
 * was briefly unavailable` on that report while the CLI still exited 0 with
 * `contexts[].error` set. Retry add once too. Do not retry `capability
 * remove`: the first call already deleted the local definition, so a retry
 * finds nothing left, skips the Kody report, and exits 1.
 *
 * Do not retry `execute` or other context hops (`policy`, `commands on`):
 * `execute` has no idempotency key, so a lost response would start a
 * second run.
 */

const retryableExecutionContextCliPatterns = [
	/\bfetch failed\b/,
	/Could not reach the Kody API/,
	/\bECONNRESET\b/,
	/\bETIMEDOUT\b/,
	/\bUND_ERR_CONNECT_TIMEOUT\b/,
	/\bUND_ERR_SOCKET\b/,
	/\bEAI_AGAIN\b/,
	/\bENOTFOUND\b/,
	/socket hang up/,
	/Kody storage was briefly unavailable/,
] as const

function cliFailureText(error: unknown): string {
	if (!(error instanceof Error)) return String(error)
	const extra = error as Error & { stdout?: unknown; stderr?: unknown }
	return [error.message, extra.stdout, extra.stderr]
		.filter((part): part is string => typeof part === 'string')
		.join('\n')
}

function isRetryableExecutionContextCliFailure(text: string) {
	return retryableExecutionContextCliPatterns.some((pattern) =>
		pattern.test(text),
	)
}

function isRetryableExecutionContextCliHop(args: ReadonlyArray<string>) {
	if (args[0] !== 'context') return false
	if (args[1] === 'register') return true
	return args[1] === 'capability' && args[2] === 'add'
}

export function shouldRetryExecutionContextCli(
	error: unknown,
	args: ReadonlyArray<string> = [],
) {
	if (!isRetryableExecutionContextCliHop(args)) return false
	return isRetryableExecutionContextCliFailure(cliFailureText(error))
}

export type CapabilityReportContext = {
	id?: string
	error?: string
}

export function capabilityReportErrorText(
	contexts: ReadonlyArray<CapabilityReportContext>,
) {
	return contexts
		.filter((context) => context.error)
		.map((context) => `${context.id ?? 'unknown'}: ${context.error}`)
		.join('; ')
}

export function shouldRetryExecutionContextCapabilityReport(
	contexts: ReadonlyArray<CapabilityReportContext>,
	args: ReadonlyArray<string> = [],
) {
	if (!isRetryableExecutionContextCliHop(args)) return false
	const errors = contexts
		.map((context) => context.error)
		.filter(
			(error): error is string => typeof error === 'string' && error.length > 0,
		)
	if (errors.length === 0) return false
	return errors.every((error) => isRetryableExecutionContextCliFailure(error))
}
