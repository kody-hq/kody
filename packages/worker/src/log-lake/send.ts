import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { logLakeRecordProblem, type LogLakeRecord } from './record.ts'

/** The part of a Pipelines stream binding Kody uses. */
export type LogLakeStream = {
	send(records: Array<LogLakeRecord>): Promise<void>
}

const maxAttempts = 3
const attemptTimeoutMs = 5_000
const retryDelayMs = 100

/**
 * Resolves once the stream confirms it has the records. A retry after a lost
 * answer can store a record twice, so readers count distinct `event_id`s.
 */
export async function sendLogLakeRecords(
	stream: LogLakeStream,
	records: Array<LogLakeRecord>,
): Promise<void> {
	for (const record of records) {
		const problem = logLakeRecordProblem(record)
		// The reason only: the record can hold names people chose.
		if (problem) throw new Error(`log_lake_record_rejected:${problem}`)
	}
	for (let attempt = 1; ; attempt += 1) {
		try {
			await withDeadline(
				{ label: 'log-lake-send', timeoutMs: attemptTimeoutMs },
				() => stream.send(records),
			)
			return
		} catch (error) {
			if (attempt >= maxAttempts) throw error
			await new Promise((resolve) =>
				setTimeout(resolve, retryDelayMs * 2 ** (attempt - 1)),
			)
		}
	}
}
