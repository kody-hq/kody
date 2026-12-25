import { expect, test, vi } from 'vitest'
import {
	transientDatabaseUnavailableMessage,
	transientOverloadHeader,
} from '#worker/d1-retry.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { respondToRuntimeStorageUnavailable } from '#worker/runtime-worker-storage-unavailable.ts'

const request = new Request(
	'https://demo--acme.kody.run/_assets/app.js?token=secret',
)
const reportInfraHiccup = vi.hoisted(() => vi.fn())
vi.mock('#worker/infra-hiccup-sentry.ts', () => ({ reportInfraHiccup }))

test('a D1 overload while serving a runtime request answers 503 and logs the route and error class', async () => {
	consoleWarn.mockImplementation(() => {})
	const response = await respondToRuntimeStorageUnavailable(
		request,
		async () => {
			throw new Error(
				'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
			)
		},
	)
	expect(response.status).toBe(503)
	expect(response.headers.get('Retry-After')).toBe('5')
	expect(response.headers.get(transientOverloadHeader)).toBe('d1')
	expect(response.headers.get('Cache-Control')).toBe('no-store')
	expect(await response.text()).toBe(transientDatabaseUnavailableMessage)
	expect(reportInfraHiccup).toHaveBeenCalledWith({
		kind: 'd1_transient',
		operation: 'runtime_worker_fetch',
		attempts: null,
		errorClass: 'overloaded',
	})
	expect(
		consoleWarn.mock.calls.map(([line]) => JSON.parse(String(line))),
	).toEqual([
		{
			event: 'runtime_storage_unavailable',
			method: 'GET',
			hostname: 'demo--acme.kody.run',
			route: '/_assets/app.js',
			errorClass: 'overloaded',
			attempts: null,
		},
	])
})

test('other runtime errors still throw', async () => {
	const failure = new Error('boom')
	await expect(
		respondToRuntimeStorageUnavailable(request, async () => {
			throw failure
		}),
	).rejects.toBe(failure)
})

test('successful responses pass through', async () => {
	const ok = new Response('ok')
	await expect(
		respondToRuntimeStorageUnavailable(request, async () => ok),
	).resolves.toBe(ok)
})
