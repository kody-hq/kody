import type { ErrorEvent } from '@sentry/core'
import { expect, test } from 'vitest'
import { isBareRetryableD1LockMessage } from './d1-retry.ts'
import {
	filterJobsWorkerSentryEvent,
	filterRetryableD1LockSentryEvent,
} from './sentry-options.ts'

const d1LongRunningExport =
	'D1_ERROR: Currently processing a long-running export.'

function rebuildFailureWrapper(causeMessage: string) {
	return `Package source publish succeeded, but bundle artifact rebuild failed for source "source-1" at commit "commit-1". Succeeded: none. Failed: { kind "app", artifact "<default>", entry "index.ts", bundle "app" }: ${causeMessage}. Re-run the publish capability to repair artifacts.`
}

function exceptionEvent(...values: Array<string>): ErrorEvent {
	return {
		type: undefined,
		exception: {
			values: values.map((value) => ({ value })),
		},
	}
}

test('jobs-worker beforeSend drops bare long-running export and keeps wrappers', () => {
	expect(
		isBareRetryableD1LockMessage(
			'D1_ERROR: Currently processing a long-running export.',
		),
	).toBe(true)
	expect(
		filterRetryableD1LockSentryEvent(exceptionEvent(d1LongRunningExport)),
	).toBe(null)
	expect(filterJobsWorkerSentryEvent(exceptionEvent(d1LongRunningExport))).toBe(
		null,
	)
	expect(
		filterJobsWorkerSentryEvent(
			exceptionEvent(rebuildFailureWrapper(d1LongRunningExport)),
		),
	).toEqual(exceptionEvent(rebuildFailureWrapper(d1LongRunningExport)))
})
