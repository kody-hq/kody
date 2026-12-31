import { redactKodyCredentials } from '@kody-internal/shared/api-token-format.ts'
import type { RunLogLevel } from './types.ts'
import type { BuildUploadProgress } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { redactGuestClaimLinks } from '#universal/guest-claim-link.ts'

export type CheckBatch = {
	kind: 'typecheck' | 'bundle'
	index: number
	total: number
}

/** Set by the host, never inferred from a console prefix or a daemon frame. */
type BuildOutput = {
	source: 'executor' | 'builder' | 'artifact' | 'check'
	level: RunLogLevel
	message: string
	attemptId?: string
	check?: { kind: string; ok: boolean }
	batch?: CheckBatch
}

export type BuildEvent = {
	seq: number
	at: string
	phase: string
	message: string
	output?: Array<BuildOutput>
	/** Reserve line numbers even after expiry or when a reader lacks job:read. */
	outputLines?: number
}

export type BuildOutputBatch = {
	id: string
	entries: Array<StoredBuildOutput & { checkDeliveryId?: string }>
	offset?: number
	contextRunId?: string
	upload?: BuildUploadProgress
}

// Opaque, host-only keys let the executor revoke a previously printed
// value without sending the credential itself to the log service.
export type StoredBuildOutput = BuildOutput & { consoleKey?: string }
export type ConsoleObserver = {
	(lines: Array<string>): Promise<void>
	redact?: (sanitize: (line: string) => string) => Promise<void>
}

export function maskConsoleEntry(entry: StoredBuildOutput): StoredBuildOutput {
	return {
		...entry,
		message:
			'[REDACTED SECRET]' + '\n'.repeat(entry.message.split('\n').length - 1),
	}
}

export const buildOutputRetentionMs = 24 * 60 * 60 * 1_000
export const buildOutputBudget = 1024 * 1024
export const buildOutputBatchSize = 32

export function buildOutputCutoff() {
	return new Date(Date.now() - buildOutputRetentionMs).toISOString()
}

export function redactBuildText(message: string) {
	return redactGuestClaimLinks(
		redactKodyCredentials(message.replace(/kpb_[a-f0-9]{64}/gi, '[redacted]')),
	)
}

export type StoredBuildEvent = Pick<
	BuildEvent,
	'seq' | 'at' | 'phase' | 'message'
> & {
	output_json: string | null
	output_lines: number | null
}

export function decodeBuildEvent<T extends StoredBuildEvent>(
	row: T,
): BuildEvent & Omit<T, 'output_json' | 'output_lines'> {
	const { output_json, output_lines, ...event } = row
	return {
		...event,
		...(output_lines ? { outputLines: output_lines } : {}),
		...(output_json
			? {
					output: (JSON.parse(output_json) as Array<StoredBuildOutput>).map(
						({ consoleKey: _key, ...entry }) => entry,
					),
				}
			: {}),
	}
}
