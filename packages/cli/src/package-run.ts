import { sourceSizes, checkSizeAdvice } from './publish-assets.js'
/**
 * Durable package runs. `packageCheck` and `packagePublishExternalPush` both
 * answer with a dispatched workflow handle; this follows that run to its end,
 * prints its progress, and reads the stored result.
 */
import {
	callOpenApiOperation,
	OpenApiError,
	openApiRequest,
	type OpenApiClientInput,
} from './open-api-client.js'
import {
	packageCheckBody,
	type PackageCheckFiles,
} from './package-check-files.js'

const terminalRunStatuses = new Set([
	'complete',
	'errored',
	'terminated',
	'cancelled',
])

export type PackageRunProgress = {
	phase: string
	message: string
	done?: number
	total?: number
}

type PackageRunClient = Pick<
	OpenApiClientInput,
	'token' | 'apiUrl' | 'fetchFn' | 'org' | 'onHttpDebug'
>

export type FollowPackageRunInput = PackageRunClient & {
	workflowId: string
	/** Called when the run reports a phase or chunk count it has not yet. */
	onProgress?: (progress: PackageRunProgress) => void
	/** Aborting cancels the run on the server, then rejects. */
	signal?: AbortSignal
	pollMs?: number
}

export class PackageRunCancelledError extends Error {
	constructor(workflowId: string, cancelled = true) {
		super(
			cancelled
				? `Cancelled run ${workflowId}.`
				: `Stopped following run ${workflowId}, but could not cancel it (cancelling needs \`job:execute\`); it keeps running on Kody.`,
		)
		this.name = 'PackageRunCancelledError'
	}
}

/** The run ended without a result: Kody failed, or the publish was refused. */
export class PackageRunFailedError extends Error {
	readonly workflowId: string
	readonly runStatus: string
	readonly reason: string
	/** How to retry when retrying is the fix; null when it is not. */
	readonly retryHint: string | null

	constructor(input: {
		workflowId: string
		status: string
		reason: string
		retryHint?: string | null
	}) {
		const retryHint = input.retryHint ?? null
		super(retryHint ? `${input.reason} ${retryHint}` : input.reason)
		this.name = 'PackageRunFailedError'
		this.workflowId = input.workflowId
		this.runStatus = input.status
		this.reason = input.reason
		this.retryHint = retryHint
	}
}

function asRecord(value: unknown) {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null
}

function readProgress(value: unknown): PackageRunProgress | null {
	const record = asRecord(value)
	if (
		!record ||
		typeof record.phase !== 'string' ||
		typeof record.message !== 'string'
	) {
		return null
	}
	return {
		phase: record.phase,
		message: record.message,
		...(typeof record.done === 'number' ? { done: record.done } : {}),
		...(typeof record.total === 'number' ? { total: record.total } : {}),
	}
}

/** `workflow_id` from a dispatched answer, or null when it is not one. */
export function readDispatchedWorkflowId(value: unknown) {
	const record = asRecord(value)
	return record?.status === 'dispatched' &&
		typeof record.workflow_id === 'string' &&
		record.workflow_id
		? record.workflow_id
		: null
}

async function sleep(ms: number, signal: AbortSignal | undefined) {
	await new Promise<void>((resolve) => {
		const timer = setTimeout(done, ms)
		function done() {
			clearTimeout(timer)
			signal?.removeEventListener('abort', done)
			resolve()
		}
		signal?.addEventListener('abort', done, { once: true })
	})
}

const maxTransientPollFailures = 6

const transientNetworkErrorCodePattern =
	/^(?:ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|UND_ERR_SOCKET|UND_ERR_BODY_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_CONNECT_TIMEOUT)$/

function hasTransientNetworkCode(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false
	const code = (error as { code?: unknown }).code
	if (typeof code === 'string' && transientNetworkErrorCodePattern.test(code)) {
		return true
	}
	return hasTransientNetworkCode((error as { cause?: unknown }).cause)
}

function isTransientPollError(error: unknown): boolean {
	if (error instanceof OpenApiError) {
		if (
			error.status === 408 ||
			error.status === 429 ||
			(error.status !== null && error.status >= 500)
		) {
			return true
		}
		return error.status === null && error.sent !== undefined
	}
	if (error instanceof TypeError) return true
	return hasTransientNetworkCode(error)
}

function transientPollRetryDelayMs(
	error: unknown,
	failures: number,
	pollMs: number | undefined,
): number {
	const baseMs = pollMs ?? 1_500
	const backoffMs = Math.min(15_000, baseMs * 2 ** (failures - 1))
	if (pollMs !== undefined) return backoffMs
	const retryAfterMs =
		error instanceof OpenApiError &&
		typeof error.retryAfterSeconds === 'number' &&
		error.retryAfterSeconds > 0
			? Math.min(65_000, error.retryAfterSeconds * 1_000)
			: 0
	return Math.max(backoffMs, retryAfterMs)
}

/**
 * Poll `packageRunResult` until the run stores its result, and return it.
 * Retries transient HTTP 5xx/408/429 and network errors on the read-only poll.
 * Rejects with {@link PackageRunFailedError} when the run ended without one.
 */
export async function followPackageRun(
	input: FollowPackageRunInput,
): Promise<Record<string, unknown>> {
	const { workflowId, onProgress, signal, pollMs, ...client } = input
	let lastProgress = ''
	let consecutivePollFailures = 0
	for (;;) {
		if (signal?.aborted) {
			const cancelled = await callOpenApiOperation({
				...client,
				operationId: 'workflowRunCancel',
				params: { id: workflowId },
			}).then(
				() => true,
				() => false,
			)
			throw new PackageRunCancelledError(workflowId, cancelled)
		}
		// One read under `package:read`: the run's status and progress, and its
		// stored result once there is one.
		let run: Record<string, unknown> | null
		try {
			run = asRecord(
				await callOpenApiOperation({
					...client,
					operationId: 'packageRunResult',
					params: { workflow_id: workflowId },
					...(signal ? { signal } : {}),
				}),
			)
			consecutivePollFailures = 0
		} catch (error) {
			if (signal?.aborted) continue
			if (
				!isTransientPollError(error) ||
				consecutivePollFailures >= maxTransientPollFailures
			) {
				throw error
			}
			consecutivePollFailures += 1
			const statusLabel =
				error instanceof OpenApiError && error.status !== null
					? `HTTP ${error.status}`
					: 'network error'
			const reqIdSuffix =
				error instanceof OpenApiError && error.requestId
					? `, request id ${error.requestId}`
					: ''
			const retryProgress: PackageRunProgress = {
				phase: 'poll_retry',
				message: `Transient error polling run ${workflowId} (${statusLabel}${reqIdSuffix}); retrying (${consecutivePollFailures}/${maxTransientPollFailures})...`,
			}
			const key = JSON.stringify(retryProgress)
			if (key !== lastProgress) {
				lastProgress = key
				onProgress?.(retryProgress)
			}
			await sleep(
				transientPollRetryDelayMs(error, consecutivePollFailures, pollMs),
				signal,
			)
			continue
		}
		const progress = readProgress(run?.progress)
		if (progress) {
			const key = JSON.stringify(progress)
			if (key !== lastProgress) {
				lastProgress = key
				onProgress?.(progress)
			}
		}
		// A publish that was refused ends its run errored and still stores the
		// full refusal; a run Kody itself failed stores nothing.
		const result = asRecord(run?.result)
		if (result) return result
		const status = typeof run?.status === 'string' ? run.status : null
		if (!status) {
			throw new PackageRunFailedError({
				workflowId,
				status: 'unknown',
				reason: `Run ${workflowId} was not found.`,
			})
		}
		if (terminalRunStatuses.has(status)) {
			const lastError =
				typeof run?.last_error === 'string' && run.last_error.trim()
					? run.last_error
					: null
			throw new PackageRunFailedError({
				workflowId,
				status,
				reason:
					status === 'complete'
						? `Run ${workflowId} completed, but its result is no longer stored.`
						: (lastError ??
							`Run ${workflowId} ended ${status} before Kody recorded why. Retry; if it fails the same way, report run ${workflowId}.`),
				retryHint:
					typeof run?.retry_hint === 'string' && run.retry_hint
						? run.retry_hint
						: null,
			})
		}
		await sleep(pollMs ?? 1_500, signal)
	}
}

export type PackageLiveCommits = {
	published_commit: string | null
	serving_commit: string | null
}

/**
 * Reconcile a publish run error after `packagePublishExternalPush` already
 * dispatched a workflow. When a read-only status check confirms the intended
 * commit is already published and serving, report a non-failure partial-state
 * result instead of telling the caller to retry an already completed write.
 * Returns null for errors that should be rethrown (cancellation, auth/4xx).
 */
export async function reconcilePublishRunFailure(input: {
	error: unknown
	workflowId: string
	packageId: string | null
	intendedCommit: string | null
	/** Asset publishes can keep the same commit while switching asset digests; commit equality alone cannot confirm them. */
	hasAssetChanges?: boolean
	readPackageState: (packageId: string) => Promise<PackageLiveCommits | null>
}): Promise<Record<string, unknown> | null> {
	const readState = async () =>
		input.packageId
			? await input.readPackageState(input.packageId).catch(() => null)
			: null
	const canConfirmByCommit =
		Boolean(input.intendedCommit) && input.hasAssetChanges !== true

	if (input.error instanceof PackageRunFailedError) {
		if (input.packageId && canConfirmByCommit && input.intendedCommit) {
			const pkg = await readState()
			if (
				pkg &&
				pkg.published_commit === input.intendedCommit &&
				pkg.serving_commit === input.intendedCommit
			) {
				return {
					status: 'published',
					published_commit: input.intendedCommit,
					serving_commit: input.intendedCommit,
					workflow_id: input.workflowId,
					partial_follow_up: true,
					follow_up_error: input.error.reason,
					message: `Commit ${input.intendedCommit.slice(0, 12)} is published and serving, but workflow ${input.workflowId} reported an error during follow-up (${input.error.reason}). No retry is needed.`,
				}
			}
		}
		return {
			status: 'failed',
			workflow_id: input.error.workflowId,
			run_status: input.error.runStatus,
			message: input.error.reason,
			retryable: input.error.retryHint !== null,
			retry_hint: input.error.retryHint,
		}
	}

	if (!isTransientPollError(input.error)) return null

	const errorDetail =
		input.error instanceof Error ? input.error.message : String(input.error)
	const pkg = await readState()
	if (
		canConfirmByCommit &&
		input.intendedCommit &&
		pkg &&
		pkg.published_commit === input.intendedCommit &&
		pkg.serving_commit === input.intendedCommit
	) {
		return {
			status: 'published',
			published_commit: input.intendedCommit,
			serving_commit: input.intendedCommit,
			workflow_id: input.workflowId,
			partial_follow_up: true,
			follow_up_error: errorDetail,
			message: `Commit ${input.intendedCommit.slice(0, 12)} is published and serving, but polling workflow ${input.workflowId} did not finish (${errorDetail}). No retry is needed.`,
		}
	}

	const stateNote = pkg
		? ` Current package state: published_commit=${pkg.published_commit ?? 'none'}, serving_commit=${pkg.serving_commit ?? 'none'}.`
		: ''
	return {
		status: 'uncertain',
		workflow_id: input.workflowId,
		...(input.intendedCommit ? { intended_commit: input.intendedCommit } : {}),
		...(pkg
			? {
					published_commit: pkg.published_commit,
					serving_commit: pkg.serving_commit,
				}
			: {}),
		error: errorDetail,
		message: `Publish workflow ${input.workflowId} was dispatched, but Kody could not confirm the final result (${errorDetail}).${stateNote} Run a read-only status check with \`kody api packageRunResult --params '{"workflow_id":"${input.workflowId}"}'\` or \`packageGet\` before retrying.`,
	}
}

/** Upload the tree, start the durable check, and follow it to its result. */
export async function runDurablePackageCheck(
	input: PackageRunClient & {
		tree: PackageCheckFiles
		/** Skip the cloud artifact rebuild when `--build local` built locally. */
		skipArtifactBuild?: boolean
		onProgress?: (progress: PackageRunProgress) => void
		signal?: AbortSignal
		pollMs?: number
	},
): Promise<Record<string, unknown>> {
	const { tree, skipArtifactBuild, onProgress, signal, pollMs, ...client } =
		input
	const sizes = sourceSizes(tree)
	if (sizes.encoded_bytes > 24 * 1024 * 1024)
		throw new Error(
			'Check upload exceeds 25,165,824 encoded bytes. ' +
				JSON.stringify(sizes) +
				' Move generated assets to a Git-ignored kody.app.assets directory before publishing.' +
				checkSizeAdvice(tree),
		)
	const upload = asRecord(
		await openApiRequest({
			...client,
			method: 'POST',
			path: '/v1/packages/check-uploads',
			body: packageCheckBody(tree),
		}),
	)
	if (typeof upload?.upload_id !== 'string') {
		throw new Error('The package tree upload returned no upload_id.')
	}
	const workflowId = readDispatchedWorkflowId(
		await callOpenApiOperation({
			...client,
			operationId: 'packageCheck',
			params: {
				upload_id: upload.upload_id,
				...(skipArtifactBuild ? { skip_artifact_build: true } : {}),
			},
		}),
	)
	if (!workflowId) {
		throw new Error('packageCheck returned an unexpected response.')
	}
	return await followPackageRun({
		...client,
		workflowId,
		...(onProgress ? { onProgress } : {}),
		...(signal ? { signal } : {}),
		...(pollMs !== undefined ? { pollMs } : {}),
	})
}

export { abortOnInterrupt } from './interrupt.js'

export function formatPackageRunProgress(progress: PackageRunProgress) {
	return progress.message
}
