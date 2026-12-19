import { readsD1Replica } from '#worker/d1-replica-reads.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'

export function retryAuthorizationRead<T>(read: () => Promise<T>): Promise<T> {
	// A failed replica read must replay the whole request on the primary.
	return readsD1Replica() ? read() : runD1WithRetry(read)
}
