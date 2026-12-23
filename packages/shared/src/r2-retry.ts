import {
	backupR2RetryDelayMs,
	backupR2RetryMaxAttempts,
} from './backup-r2-retry.ts'

/**
 * Retryable Workers R2 service errors: InternalError, ServiceUnavailable,
 * ClientDisconnect, and TooManyRequests.
 * @see https://developers.cloudflare.com/r2/api/error-codes/#service-errors
 */
const retryableR2PlatformErrorPattern = /\((?:10001|10043|10054|10058)\)$/u

type R2RetryOptions = {
	attempts?: number
	baseDelayMs?: number
	signal?: AbortSignal
	onRetry?: (error: Error) => void
	onExhausted?: (error: Error, attempts: number) => Error
}

/** Retries a replay-safe Workers R2 operation. */
export async function retryR2PlatformErrors<T>(
	run: () => Promise<T>,
	{
		attempts = backupR2RetryMaxAttempts,
		baseDelayMs,
		signal,
		onRetry,
		onExhausted,
	}: R2RetryOptions = {},
): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		signal?.throwIfAborted()
		try {
			return await run()
		} catch (error) {
			signal?.throwIfAborted()
			if (
				!(error instanceof Error) ||
				!retryableR2PlatformErrorPattern.test(error.message.trim())
			) {
				throw error
			}
			if (attempt >= attempts) throw onExhausted?.(error, attempts) ?? error
			onRetry?.(error)
			await new Promise((resolve) =>
				setTimeout(resolve, backupR2RetryDelayMs(attempt, baseDelayMs)),
			)
		}
	}
}
