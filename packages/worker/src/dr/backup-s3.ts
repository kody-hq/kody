import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { AwsClient } from 'aws4fetch'
import {
	backupR2RetryBaseDelayMs,
	backupR2RetryDelayMs,
	backupR2RetryMaxAttempts,
} from '@kody-internal/shared/backup-r2-retry.ts'

export type DrBackupS3Config = {
	accountId: string
	bucketName: string
	accessKeyId: string
	secretAccessKey: string
}

export type DrBackupS3PutOptions = {
	contentType?: string
	/** Strong ETag precondition for updates (R2/S3 If-Match). */
	ifMatch?: string
	/** Create-only precondition (R2/S3 If-None-Match, typically `*`). */
	ifNoneMatch?: string
}

export class DrBackupPreconditionFailedError extends Error {
	readonly key: string
	readonly status: number

	constructor(key: string, status = 412) {
		super(`DR backup precondition failed for ${key}: HTTP ${status}`)
		this.name = 'DrBackupPreconditionFailedError'
		this.key = key
		this.status = status
	}
}

export type DrBackupS3Client = {
	head: (
		key: string,
	) => Effect.Effect<
		{ exists: boolean; status: number; etag: string | null },
		unknown
	>
	getText: (
		key: string,
	) => Effect.Effect<{ text: string; etag: string | null } | null, unknown>
	getBytes: (key: string) => Effect.Effect<Uint8Array | null, unknown>
	put: (
		key: string,
		body: string | Uint8Array,
		options?: DrBackupS3PutOptions,
	) => Effect.Effect<{ etag: string | null }, unknown>
}

/**
 * Transient R2/S3 HTTP statuses worth retrying. 412 stays non-retryable so
 * conditional progress.json ownership conflicts surface immediately.
 */
export function isTransientDrBackupHttpStatus(status: number) {
	return (
		status === 429 ||
		status === 500 ||
		status === 502 ||
		status === 503 ||
		status === 504
	)
}

function objectUrl(config: DrBackupS3Config, key: string) {
	const encodedKey = key
		.split('/')
		.map((part) => encodeURIComponent(part))
		.join('/')
	return `https://${config.accountId}.r2.cloudflarestorage.com/${encodeURIComponent(config.bucketName)}/${encodedKey}`
}

function readEtag(response: Response): string | null {
	const etag = response.headers.get('etag')?.trim()
	return etag && etag.length > 0 ? etag : null
}

const s3RequestTimeout = Duration.infinity

/** Fail with what the Promise API rejected with, as a `catch` block saw it. */
const s3Call = <A>(operation: string, evaluate: () => PromiseLike<A>) =>
	outbound(operation, evaluate, { timeout: s3RequestTimeout }).pipe(
		Effect.mapError(outboundCause),
	)

const drainResponseBody = (response: Response) =>
	s3Call('backup-s3.drainResponseBody', () => response.arrayBuffer()).pipe(
		Effect.ignore,
	)

export function createDrBackupS3Client(
	config: DrBackupS3Config,
	options?: {
		maxAttempts?: number
		baseDelayMs?: number
	},
): DrBackupS3Client {
	const aws = new AwsClient({
		accessKeyId: config.accessKeyId,
		secretAccessKey: config.secretAccessKey,
		service: 's3',
		region: 'auto',
	})
	const maxAttempts = options?.maxAttempts ?? backupR2RetryMaxAttempts
	const baseDelayMs = options?.baseDelayMs ?? backupR2RetryBaseDelayMs

	const signedFetch = Effect.fnUntraced(function* (
		key: string,
		init?: RequestInit,
	) {
		const request = yield* s3Call('backup-s3.sign', () =>
			aws.sign(objectUrl(config, key), init),
		)
		return yield* s3Call('backup-s3.fetch', () => fetch(request))
	})

	/**
	 * Retry transport / platform blips. Conditional headers are preserved on
	 * each attempt: a phantom success that still 412s on retry is handled by
	 * callers as `DrBackupPreconditionFailedError` (safe skip / resume).
	 */
	const signedFetchWithRetry = Effect.fnUntraced(function* (
		key: string,
		init?: RequestInit,
		options: { retryConflict?: boolean } = {},
	): Effect.fn.Return<Response, unknown> {
		let lastError: unknown
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			const outcome = yield* Effect.result(signedFetch(key, init))
			if (Result.isSuccess(outcome)) {
				const response = outcome.success
				const retryable =
					isTransientDrBackupHttpStatus(response.status) ||
					(options.retryConflict === true && response.status === 409)
				if (!retryable || attempt === maxAttempts) {
					return response
				}
				yield* drainResponseBody(response)
			} else {
				lastError = outcome.failure
				if (attempt === maxAttempts) return yield* Effect.fail(lastError)
			}
			yield* Effect.sleep(
				Duration.millis(backupR2RetryDelayMs(attempt, baseDelayMs)),
			)
		}
		return yield* Effect.fail(
			lastError ?? new Error('DR backup request failed after retries'),
		)
	})

	return {
		head: Effect.fnUntraced(function* (key) {
			const response = yield* signedFetchWithRetry(key, { method: 'HEAD' })
			if (response.status === 404) {
				return { exists: false, status: response.status, etag: null }
			}
			if (!response.ok && response.status !== 404) {
				return yield* Effect.fail(
					new Error(
						`DR backup HEAD failed for ${key}: HTTP ${response.status}`,
					),
				)
			}
			return {
				exists: response.ok,
				status: response.status,
				etag: readEtag(response),
			}
		}),
		getText: Effect.fnUntraced(function* (key) {
			const response = yield* signedFetchWithRetry(key, { method: 'GET' })
			if (response.status === 404) return null
			if (!response.ok) {
				return yield* Effect.fail(
					new Error(`DR backup GET failed for ${key}: HTTP ${response.status}`),
				)
			}
			return {
				text: yield* s3Call('backup-s3.getText', () => response.text()),
				etag: readEtag(response),
			}
		}),
		getBytes: Effect.fnUntraced(function* (key) {
			const response = yield* signedFetchWithRetry(key, { method: 'GET' })
			if (response.status === 404) return null
			if (!response.ok) {
				return yield* Effect.fail(
					new Error(`DR backup GET failed for ${key}: HTTP ${response.status}`),
				)
			}
			return new Uint8Array(
				yield* s3Call('backup-s3.getBytes', () => response.arrayBuffer()),
			)
		}),
		put: Effect.fnUntraced(function* (key, body, options = {}) {
			const headers: Record<string, string> = {
				'Content-Type': options.contentType ?? 'application/octet-stream',
			}
			if (options.ifMatch) {
				headers['If-Match'] = options.ifMatch
			}
			if (options.ifNoneMatch) {
				headers['If-None-Match'] = options.ifNoneMatch
			}
			// R2 answers a conditional PUT that races another write to the same
			// key with 409 instead of 412. Retry it; a conflict that outlasts
			// the retries is the same "someone else wrote it" signal as 412.
			const conditional = Boolean(options.ifMatch || options.ifNoneMatch)
			const response = yield* signedFetchWithRetry(
				key,
				{ method: 'PUT', headers, body: body as BodyInit },
				{ retryConflict: conditional },
			)
			if (response.status === 412 || (conditional && response.status === 409)) {
				return yield* Effect.fail(
					new DrBackupPreconditionFailedError(key, response.status),
				)
			}
			if (!response.ok) {
				return yield* Effect.fail(
					new Error(`DR backup PUT failed for ${key}: HTTP ${response.status}`),
				)
			}
			return { etag: readEtag(response) }
		}),
	}
}

export function readDrBackupS3Config(
	env: Pick<
		Env,
		| 'DR_BACKUP_ACCOUNT_ID'
		| 'DR_BACKUP_BUCKET_NAME'
		| 'DR_BACKUP_ACCESS_KEY_ID'
		| 'DR_BACKUP_SECRET_ACCESS_KEY'
	>,
): DrBackupS3Config | null {
	const accountId = env.DR_BACKUP_ACCOUNT_ID?.trim()
	const bucketName = env.DR_BACKUP_BUCKET_NAME?.trim()
	const accessKeyId = env.DR_BACKUP_ACCESS_KEY_ID?.trim()
	const secretAccessKey = env.DR_BACKUP_SECRET_ACCESS_KEY?.trim()
	if (!accountId || !bucketName || !accessKeyId || !secretAccessKey) {
		return null
	}
	return { accountId, bucketName, accessKeyId, secretAccessKey }
}
