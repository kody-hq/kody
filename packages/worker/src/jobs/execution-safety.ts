import { errorCauseChainIncludes } from '@kody-internal/shared/error-message.ts'
import { isRetryableD1LockError } from '#worker/d1-retry.ts'
import { isStorageMovingError } from '#worker/package-invocations/infrastructure-codes.ts'
import { isDurableObjectIsolateResetMessage } from '#worker/sentry-options.ts'
import { isStorageEstimateReadError } from '#worker/storage-estimate-error.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	deriveRequestContext,
	type RequestOrgBinding,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import type { RunRecord, RunRecordHandle } from '#worker/run-records/types.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { JobExecutionOutcome, PersistedJobCallerContext } from './types.ts'

const jobRetryBaseDelayMs = 5_000
const jobRetryMaximumDelayMs = 5 * 60 * 1_000
/**
 * How long after a publish a run keeps retrying while that publish's job
 * bundle is still being built and no earlier bundle exists to serve.
 */
export const pendingJobBundleRetryWindowMs = 30 * 60 * 1_000

export class TransientJobExecutionError extends Error {
	override readonly name = 'TransientJobExecutionError'
}

export function buildScheduledJobIdempotencyKey(input: {
	jobId: string
	scheduledFor: string
}) {
	return `scheduled-job:${input.jobId}:${input.scheduledFor}`
}

/**
 * D1 blips, Durable Object isolate resets (including "instance is no longer
 * active"), storage-estimate misses, and package storage frozen by a transfer. Sandbox execute often returns these
 * on `result.error` instead of throwing; claimed scheduled runs must promote
 * that string through this helper so JobManager backs off the same occurrence.
 */
export function isTransientJobExecutionError(error: unknown) {
	return (
		error instanceof TransientJobExecutionError ||
		isRetryableD1LockError(error) ||
		errorCauseChainIncludes(error, isDurableObjectIsolateResetMessage) ||
		isStorageEstimateReadError(error) ||
		isStorageMovingError(error)
	)
}

export function markPreExecutionTransientError(error: unknown): unknown {
	if (
		error instanceof TransientJobExecutionError ||
		!isTransientJobExecutionError(error)
	) {
		return error
	}
	const message = error instanceof Error ? error.message : String(error)
	return new TransientJobExecutionError(message, { cause: error })
}

export function computeJobRetryAt(input: { now: Date; retryCount: number }) {
	const delayMs = Math.min(
		jobRetryMaximumDelayMs,
		jobRetryBaseDelayMs * 2 ** Math.max(0, input.retryCount),
	)
	return new Date(input.now.valueOf() + delayMs).toISOString()
}

function replayScheduledJobRun(run: RunRecord): JobExecutionOutcome {
	const finishedAt = run.finishedAt ?? run.startedAt
	switch (run.status) {
		case 'success':
			return {
				execution: {
					ok: true,
					result: run.metadata['result'],
					logs: [],
				},
				startedAt: run.startedAt,
				finishedAt,
				durationMs: run.durationMs ?? 0,
			}
		case 'error':
			return {
				execution: {
					ok: false,
					error:
						run.errorMessage ??
						'The retained scheduled job run ended with an unknown error.',
					logs: [],
				},
				startedAt: run.startedAt,
				finishedAt,
				durationMs: run.durationMs ?? 0,
			}
		case 'running':
			throw new TransientJobExecutionError(
				'A previous execution still owns this scheduled occurrence; it will be retried without duplicate execution.',
			)
		default: {
			const exhaustive: never = run.status
			throw new Error(`Unhandled run status: ${String(exhaustive)}`)
		}
	}
}

export async function executeOrReplayScheduledJobRun(input: {
	claim:
		| { claimed: true; handle: RunRecordHandle }
		| { claimed: false; run: RunRecord }
		| null
	execute: (handle: RunRecordHandle) => Promise<JobExecutionOutcome>
}) {
	if (!input.claim) {
		throw new TransientJobExecutionError(
			'Unable to claim scheduled job idempotency key; RUN_LOG is unavailable.',
		)
	}
	if (!input.claim.claimed) {
		return replayScheduledJobRun(input.claim.run)
	}
	return await input.execute(input.claim.handle)
}

/**
 * Use the blob stored on the job row. Execution rebinds identity to that
 * row's owner, so a legacy blob whose user is a member person (not the org
 * id) still runs. A missing blob stays missing.
 * Permanent: legacy equal-id orgs stay keyed at their stable user id indefinitely (ADR 0063).
 */
export function resolveScheduledJobCallerContext(input: {
	callerContext: PersistedJobCallerContext | null
}) {
	return input.callerContext
}

/**
 * Request for a scheduled tick's run record. Prefer the job row's persisted
 * caller when present; otherwise stamp from the enablement on `source` so
 * legacy / package-synced rows still record started_by as the enabler.
 * Permanent: stored data or clients from before this change still exist.
 */
export function resolveScheduledJobRunRequest(input: {
	callerContext: PersistedJobCallerContext | null
	source: RequestSource
	orgBinding?: RequestOrgBinding
}): RequestContext | null {
	const caller = resolveScheduledJobCallerContext({
		callerContext: input.callerContext,
	})
	const enablement =
		input.source.kind === 'schedule' ? input.source.enablement : undefined
	const person = caller?.user ?? enablement?.enabler ?? null
	if (!person) return null
	return deriveRequestContext({
		user: person,
		source: input.source,
		orgBinding: input.orgBinding,
	})
}

export async function resolveScheduledJobRunRequestForOwner(input: {
	db: D1Database
	ownerId: OwnerId
	callerContext: PersistedJobCallerContext | null
	source: RequestSource
}): Promise<RequestContext | null> {
	const { callerContext } = input
	const storedUser = callerContext?.user
	const enablement =
		input.source.kind === 'schedule' ? input.source.enablement : undefined
	try {
		if (!storedUser && enablement) {
			const binding = await loadOrgBindingForOrg(
				input.db,
				enablement.enabler.userId,
				input.ownerId,
			)
			if (!binding) return null
			return resolveScheduledJobRunRequest({ ...input, orgBinding: binding })
		}
		if (
			callerContext &&
			storedUser &&
			!storedUser.personalOrgId?.trim() &&
			String(storedUser.userId) === String(input.ownerId)
		) {
			const user = await resolveBackgroundMcpUser(input.db, input.ownerId)
			if (user.userId === storedUser.userId) {
				return resolveScheduledJobRunRequest({
					...input,
					callerContext: { ...callerContext, user },
				})
			}
		}
		return resolveScheduledJobRunRequest(input)
	} catch (error) {
		throw markPreExecutionTransientError(error)
	}
}
