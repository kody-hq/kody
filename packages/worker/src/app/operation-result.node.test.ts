import { expect, test } from 'vitest'
import { operationResult, requireOperationResult } from './operation-result.ts'

test('operation results round-trip successful data and surface the server error on failure', () => {
	const success = operationResult({ ok: true, name: 'demo' }, 200)
	expect(success).toEqual({
		data: { ok: true, name: 'demo' },
		status: 200,
		headers: undefined,
	})
	expect(requireOperationResult(success)).toEqual({ ok: true, name: 'demo' })
	const failure = operationResult(
		{ ok: false, error: 'Nope.' },
		{ status: 400 },
	)
	expect(failure).toEqual({
		data: { ok: false, error: 'Nope.' },
		status: 400,
		headers: undefined,
	})
	expect(() => requireOperationResult(failure)).toThrow('Nope.')
})

test('rejects a missing payload or an already-unwrapped community install result', () => {
	// An install outcome is not an HTTP status. Returning undefined here crashed the Fork UI.
	for (const result of [
		{
			ok: true,
			status: 'installed',
			targetName: '@nstudio/tanstack-github-dashboard',
			agentPrompt: 'Review then publish.',
		},
		{ data: undefined, status: 200 },
	])
		expect(() => requireOperationResult(result as never)).toThrow(
			'Unable to complete operation.',
		)
})
