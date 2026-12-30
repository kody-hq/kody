import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import assert from 'node:assert/strict'

import { afterEach, test, vi } from 'vitest'

import {
	accessClaims,
	accessSigner,
	environment,
} from './backup-control-plane-test-support.ts'
import { handleControlPlaneFetch } from './control-plane-fetch.ts'

afterEach(() => {
	vi.restoreAllMocks()
})

const routes: Array<{ method: string; path: string }> = [
	{ method: 'GET', path: '/' },
	{ method: 'GET', path: '/ledger-status' },
	{ method: 'GET', path: '/restore-status?id=demo' },
	{ method: 'GET', path: '/seal-status?id=seal-day-2026-09-22' },
	{ method: 'POST', path: '/actions/run-backup' },
	{ method: 'POST', path: '/actions/seal-day' },
	{ method: 'POST', path: '/actions/run-drill' },
	{ method: 'POST', path: '/actions/restore/prepare' },
	{ method: 'POST', path: '/actions/restore/execute' },
	{ method: 'POST', path: '/actions/rollback/prepare' },
	{ method: 'POST', path: '/actions/rollback/execute' },
	{ method: 'POST', path: '/actions/mailbox/prepare' },
	{ method: 'POST', path: '/actions/mailbox/execute' },
]

test('fetch handler returns 403 without a valid Access JWT for every route', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => undefined)
	resetIsolateState()
	const env = environment()
	for (const route of routes) {
		const response = await handleControlPlaneFetch(
			new Request(`https://backup.example${route.path}`, {
				method: route.method,
				headers:
					route.method === 'POST'
						? { 'sec-fetch-site': 'same-origin' }
						: undefined,
			}),
			env,
			async () => Response.json({ keys: [] }),
		)
		assert.equal(response.status, 403, `${route.method} ${route.path}`)
		assert.deepEqual(await response.json(), {
			error: 'forbidden',
			code: 'access-jwt-missing',
		})
	}
})

test('fetch handler serves the dashboard with a valid Access JWT', async () => {
	resetIsolateState()
	const { fetcher, sign } = accessSigner()
	const env = environment()
	const response = await handleControlPlaneFetch(
		new Request('https://backup.example/', {
			headers: { 'cf-access-jwt-assertion': sign(accessClaims(env)) },
		}),
		env,
		fetcher,
	)
	assert.equal(response.status, 200)
	assert.match(response.headers.get('content-type') ?? '', /text\/html/)
})

test('confirmed Mailbox import signs the completed restore day without contacting origin', async () => {
	resetIsolateState()
	const { fetcher, sign } = accessSigner()
	const env = environment()
	const day = '2026-09-22'
	Object.assign(env.RESTORE_WORKFLOW, {
		get: async () => ({
			status: async () => ({
				status: 'complete',
				output: { phase: 'complete', day, storeRestoreComplete: true },
			}),
		}),
	})
	const send = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async (url, init) => {
			assert.equal(url, env.RESTORE_WORKER_ORIGIN + '/mailbox')
			assert.ok(new Headers(init?.headers).has('x-dr-signature'))
			assert.equal(JSON.parse(String(init?.body)).day, day)
			return Response.json({ done: true, verified: true })
		})
	const post = (action: string, fields: Record<string, string>) =>
		handleControlPlaneFetch(
			new Request('https://backup.example/actions/mailbox/' + action, {
				method: 'POST',
				headers: {
					'cf-access-jwt-assertion': sign(accessClaims(env)),
					'sec-fetch-site': 'same-origin',
					origin: 'https://backup.example',
				},
				body: new URLSearchParams({ id: 'demo', ...fields }),
			}),
			env,
			fetcher,
		)
	const form = await (await post('prepare', {})).text()
	const fields = {
		token: form.match(/name="token" value="([^"]+)"/)?.[1] ?? '',
		expiresAt: form.match(/name="expiresAt" value="([^"]+)"/)?.[1] ?? '',
		request: JSON.stringify({ owners: 'all-from-index', day: '2026-01-01' }),
	}
	vi.spyOn(console, 'error').mockImplementationOnce(() => undefined)
	await post('execute', { ...fields, typedDatabaseName: 'wrong' })
	assert.equal(send.mock.calls.length, 0)
	const result = await post('execute', {
		...fields,
		typedDatabaseName: env.SOURCE_DATABASE_NAME,
	})
	assert.match(await result.text(), /Import verified/)
	assert.equal(send.mock.calls.length, 1)
})
