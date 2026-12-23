import { D1AttemptTimeoutError, runD1WithRetry } from '#worker/d1-retry.ts'
import {
	type DeadlineClock,
	DeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export function readPublishD1<T>(
	{ label, clock }: { label: string; clock?: DeadlineClock },
	read: () => Promise<T>,
): Promise<T> {
	const timeoutMs = outboundTimeoutMs.d1
	return withDeadline({ label, timeoutMs, clock }, async (signal) => {
		try {
			return await runD1WithRetry(
				() => {
					signal.throwIfAborted()
					return read()
				},
				{
					maxAttempts: 3,
					baseDelayMs: 150,
					attemptTimeoutMs: 8_000,
					jitter: true,
				},
			)
		} catch (error) {
			if (error instanceof D1AttemptTimeoutError) {
				throw new DeadlineExceededError(label, timeoutMs)
			}
			throw error
		}
	})
}
