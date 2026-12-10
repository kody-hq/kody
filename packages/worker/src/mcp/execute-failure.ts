import { z } from 'zod'
import {
	isRetryableD1StorageUnavailabilityError,
	transientDatabaseUnavailableMessage,
} from '#worker/d1-retry.ts'
import { classifyTransientDurableObjectError } from '#worker/durable-object-reset-retry.ts'
import { isArtifactsGitTransientRemapError } from '#worker/repo/artifacts-git-retry.ts'
import type { RunRecordHandle } from '#worker/run-records/types.ts'

const platformFailureKind = z.enum([
	'd1_transient',
	'durable_object_transient',
	'artifact_preparation_failed',
])

export const executeFailureSchema = z
	.union([
		z.object({
			started: z.literal(false),
			safe_to_retry: z.literal(true),
			kind: platformFailureKind,
			message: z.string(),
		}),
		z.object({
			started: z.boolean().nullable(),
			safe_to_retry: z.literal(false),
			kind: platformFailureKind.nullable(),
			message: z.string(),
		}),
	])
	.describe(
		'Execution start evidence and retry guidance for a failed hosted execute. Null started means Kody could not verify whether module code ran.',
	)

export type ExecuteStartEvidence = {
	started: boolean | null
	preparingArtifact?: boolean
}

function classifyExecutePlatformFailure(
	error: unknown,
	artifactPreparation: boolean,
) {
	if (isRetryableD1StorageUnavailabilityError(error)) return 'd1_transient'
	if (classifyTransientDurableObjectError(error))
		return 'durable_object_transient'
	if (artifactPreparation && isArtifactsGitTransientRemapError(error)) {
		return 'artifact_preparation_failed'
	}
	return null
}

export function classifyExecuteFailure(
	started: ExecuteStartEvidence['started'],
	error: unknown,
	artifactPreparation = false,
): z.infer<typeof executeFailureSchema> | undefined {
	const kind = classifyExecutePlatformFailure(error, artifactPreparation)
	if (started === false && kind) {
		const detail =
			kind === 'd1_transient'
				? transientDatabaseUnavailableMessage
				: kind === 'durable_object_transient'
					? 'Kody execution infrastructure was briefly unavailable. Retry in a few seconds.'
					: 'Kody could not prepare the execution artifacts. Retry in a few seconds.'
		return {
			started,
			safe_to_retry: true,
			kind,
			message: `The module did not start. It is safe to retry. ${detail}`,
		}
	}
	if (started === true) {
		return {
			started,
			safe_to_retry: false,
			kind,
			message: 'The module started. Side effects may have happened.',
		}
	}
	if (started === null && kind) {
		return {
			started,
			safe_to_retry: false,
			kind,
			message:
				'Kody could not verify whether the module started. Side effects may have happened.',
		}
	}
	return undefined
}

export function readExecuteFailure(
	metadata: Record<string, unknown> | null | undefined,
) {
	const parsed = executeFailureSchema.safeParse(metadata?.['executionFailure'])
	return parsed.success ? parsed.data : undefined
}

export function recordExecuteFailure(
	handle: RunRecordHandle | null,
	failure: ReturnType<typeof classifyExecuteFailure>,
) {
	if (handle?.context.surface !== 'execute' || !failure) return
	handle.context.metadata = {
		...handle.context.metadata,
		executionFailure: failure,
	}
}
