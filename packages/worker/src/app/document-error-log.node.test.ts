import { expect, test, vi } from 'vitest'
import { getRequestContext, runWithRequestContext } from '../request-context.ts'
import {
	isD1UnavailableDocumentFailure,
	logDocumentErrors,
} from './document-error-log.ts'

test.each([
	[false, 'the D1 primary'],
	[true, 'a D1 replica session'],
])(
	'a failed route logs its error and D1 source (replica session: %s)',
	async (replica, source) => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
		const request = new Request('https://kody.codes/@kody')
		await runWithRequestContext(request, async () => {
			if (replica) {
				getRequestContext(request)!.d1ReplicaReads = {
					start: 'first-unconstrained',
					allowed: true,
					session: {} as D1DatabaseSession,
				}
			}
			logDocumentErrors([
				{ status: 'success', routeId: '__root__' },
				{
					status: 'error',
					routeId: '/$owner',
					error: new TypeError('no rows'),
				},
			])
		})
		expect(consoleError).toHaveBeenCalledTimes(1)
		expect(consoleError).toHaveBeenCalledWith(
			`Document route /$owner failed while reading ${source}:`,
			expect.stringMatching(/^TypeError: no rows\n.*document-error-log/s),
		)
		consoleError.mockRestore()
	},
)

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
