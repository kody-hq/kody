import { expect, test } from 'vitest'
import { runNowSuccessMessage } from './account-jobs-shared.ts'

test('Run now shows the run outcome before a stale record warning', () => {
	const recordWarning = 'The job record may be out of date.'
	const message = (runNow: { ok: boolean; error: string | null }) =>
		runNowSuccessMessage({
			ok: true,
			jobId: 'job-1',
			runNow: { ...runNow, recordWarning },
		})
	expect(message({ ok: true, error: null })).toBe(
		`Job ran successfully. ${recordWarning}`,
	)
	expect(message({ ok: false, error: 'execution failed' })).toBe(
		`Run finished with an error: execution failed. ${recordWarning}`,
	)
})
