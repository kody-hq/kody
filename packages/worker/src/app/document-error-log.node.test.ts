import { expect, test } from 'vitest'
import { isD1UnavailableDocumentFailure } from './document-error-log.ts'

test('a page that failed only because D1 was overloaded is a retryable failure', () => {
	const overloaded = new Error(
		'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
	)
	expect(
		isD1UnavailableDocumentFailure([
			{ status: 'success' },
			{ status: 'error', error: overloaded },
			{
				status: 'error',
				error: new Error('loader failed', {
					cause: new Error('D1_ERROR: Network connection lost.'),
				}),
			},
		]),
	).toBe(true)
	// Any other failure keeps the 500.
	expect(
		isD1UnavailableDocumentFailure([
			{ status: 'error', error: overloaded },
			{ status: 'error', error: new TypeError('no rows') },
		]),
	).toBe(false)
	expect(isD1UnavailableDocumentFailure([{ status: 'success' }])).toBe(false)
})
