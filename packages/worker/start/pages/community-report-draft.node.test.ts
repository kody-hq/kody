import { expect, test } from 'vitest'
import { createReportDraft } from './community-report-draft.ts'

test('an edit during report submission keeps the new draft and hides the old result', async () => {
	let reason = ''
	const draft = createReportDraft((text) => {
		reason = text
	})
	draft.edit('First reason')
	const first = draft.capture(() => true)
	const completed = Promise.resolve().then(first.clear)
	draft.edit('Second reason')
	await completed
	expect(reason).toBe('Second reason')
	expect(first.isCurrent()).toBe(false)

	// Retyping the same text does not make an older submission current.
	const second = draft.capture(() => true)
	draft.edit('')
	draft.edit('Second reason')
	second.clear()
	expect(reason).toBe('Second reason')
	expect(second.isCurrent()).toBe(false)

	const latest = draft.capture(() => true)
	latest.clear()
	expect(reason).toBe('')
	expect(latest.isCurrent()).toBe(true)
	draft.edit('Another report')
	expect(latest.isCurrent()).toBe(false)
})

test('leaving the page invalidates an unchanged report submission', () => {
	let samePage = true
	let reason = ''
	const draft = createReportDraft((text) => {
		reason = text
	})
	draft.edit('Still editing')
	const submission = draft.capture(() => samePage)
	samePage = false
	submission.clear()
	expect(reason).toBe('Still editing')
	expect(submission.isCurrent()).toBe(false)
})
