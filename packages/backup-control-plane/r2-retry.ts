import { retryR2PlatformErrors } from '@kody-internal/shared/r2-retry.ts'
import { BackupError } from './backup-policy.ts'
import type { BackupEnvironment } from './backup-types.ts'

export type R2RetryOptions = {
	attempts?: number
	baseDelayMs?: number
}

type R2PutValue = Parameters<R2Bucket['put']>[1]

/** A stream is consumed by the first attempt, so only buffered bodies replay. */
function isReplayablePutValue(value: R2PutValue): boolean {
	return !(value instanceof ReadableStream)
}

/**
 * Wraps a bucket so every head/get/list/delete, and every put with a buffered
 * body, retries documented transient R2 platform errors with jittered
 * backoff. Logical errors (bucket lock 10069, precondition, missing keys)
 * pass through on the first attempt. Puts are safe to replay: backup writes
 * are create-only (`etagDoesNotMatch: '*'`) on locked prefixes with
 * deterministic bytes, and the remaining writes overwrite a fixed key with
 * the same body.
 */
export function retryingR2Bucket(
	bucket: R2Bucket,
	options: R2RetryOptions = {},
): R2Bucket {
	const retry = <T>(operation: string, run: () => Promise<T>) =>
		retryR2PlatformErrors(run, {
			...options,
			onExhausted: (error, attempts) =>
				new BackupError(
					'r2-platform-error',
					`R2 ${operation} still failing after ${attempts} attempts: ${error.message}`,
					true,
				),
		})
	return {
		head: (key) => retry('head', () => bucket.head(key)),
		get: ((key: string, getOptions?: R2GetOptions) =>
			retry('get', () => bucket.get(key, getOptions))) as R2Bucket['get'],
		put: ((key: string, value: R2PutValue, putOptions?: R2PutOptions) =>
			isReplayablePutValue(value)
				? retry('put', () => bucket.put(key, value, putOptions))
				: bucket.put(key, value, putOptions)) as R2Bucket['put'],
		delete: (keys) => retry('delete', () => bucket.delete(keys)),
		list: (listOptions) => retry('list', () => bucket.list(listOptions)),
		createMultipartUpload: (key, multipartOptions) =>
			bucket.createMultipartUpload(key, multipartOptions),
		resumeMultipartUpload: (key, uploadId) =>
			bucket.resumeMultipartUpload(key, uploadId),
	}
}

export function withRetryingBackupBucket(
	env: BackupEnvironment,
): BackupEnvironment {
	return { ...env, BACKUP_BUCKET: retryingR2Bucket(env.BACKUP_BUCKET) }
}
