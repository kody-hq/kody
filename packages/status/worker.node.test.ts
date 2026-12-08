import { expect, test, vi } from 'vitest'
import { statusIncidentWindowPath } from '@kody-internal/shared/status-incident-window.ts'
import { statusFaviconPath } from './favicon.ts'
import type { StatusWorkerEnv } from './status-store.ts'
import worker from './worker.ts'

type StatusFetch = typeof worker.fetch

function workerRequest(url: string, init?: RequestInit) {
	return new Request(url, init) as Parameters<StatusFetch>[0]
}

function unusedStore(): StatusWorkerEnv['STATUS_STORE'] {
	return {
		idFromName() {
			throw new Error('STATUS_STORE should not be used for /maintenance')
		},
		get() {
			throw new Error('STATUS_STORE should not be used for /maintenance')
		},
	} as unknown as StatusWorkerEnv['STATUS_STORE']
}

function env(): Parameters<StatusFetch>[1] {
	return {
		STATUS_STORE: unusedStore(),
		ASSETS: {
			fetch: vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
		},
		PRIMARY_ORIGIN: 'https://kody.codes',
		PACKAGE_APP_ORIGIN: 'https://kody.run',
		STATUS_PAGE_URL: 'https://status.kody.build',
		ALERT_EMAIL_TO: 'ops@example.com',
		ALERT_EMAIL_FROM: 'status@example.com',
		BUILD_COMMIT: 'abc123',
	}
}

test('incident window lookup requires HTTPS, GET, and the maintenance bearer', async () => {
	const path = statusIncidentWindowPath({ kind: 'manual', id: 1 })
	const url = `https://status.kody.build${path}`
	const secret = 'test-incident-secret'
	const authorized = { Authorization: `Bearer ${secret}` }
	const statusEnv = { ...env(), STATUS_INCIDENT_EVENT_SECRET: secret }
	expect((await worker.fetch(workerRequest(url), statusEnv)).status).toBe(401)
	const write = await worker.fetch(
		workerRequest(url, { method: 'POST', headers: authorized }),
		statusEnv,
	)
	expect(write.status).toBe(405)
	expect(write.headers.get('Allow')).toBe('GET')
	expect(
		(
			await worker.fetch(
				workerRequest(`http://status.kody.build${path}`, {
					headers: authorized,
				}),
				statusEnv,
			)
		).status,
	).toBe(400)
	expect(
		(await worker.fetch(workerRequest(url, { headers: authorized }), env()))
			.status,
	).toBe(503)
})

test('GET /maintenance returns the static page without touching status storage', async () => {
	const response = await worker.fetch(
		workerRequest('https://status.kody.build/maintenance'),
		env(),
	)
	expect(response.status).toBe(200)
	expect(response.headers.get('Cache-Control')).toBe('no-store')
	expect(response.headers.get('Content-Type')).toContain('text/html')
	const html = await response.text()
	expect(html).toContain('href="https://status.kody.build/"')
	expect(html).toContain(`href="${statusFaviconPath('unknown')}"`)
})

test('GET /health stays independent of the maintenance page', async () => {
	const response = await worker.fetch(
		workerRequest('https://status.kody.build/health'),
		env(),
	)
	expect(response.status).toBe(200)
	await expect(response.json()).resolves.toEqual({
		ok: true,
		commit: 'abc123',
	})
})

test.each([
	'/',
	'/health',
	'/status.json?component=app&tag=a%2Fb&tag=c',
	'/status-breakout.js',
	'/status.webmanifest',
	'/ops-sw.js',
])(
	'redirects legacy status requests for %s without changing the path or query',
	async (path) => {
		const bindings = env()
		const response = await worker.fetch(
			workerRequest(`https://status.kody.codes${path}`),
			bindings,
		)
		expect(response.status).toBe(308)
		expect(response.headers.get('Location')).toBe(
			`https://status.kody.build${path}`,
		)
		expect(bindings.ASSETS.fetch).not.toHaveBeenCalled()
	},
)

test('serves static assets on the canonical host', async () => {
	const request = workerRequest('https://status.kody.build/status-breakout.js')
	const asset = new Response('asset contents')
	const fetch = vi.fn().mockResolvedValue(asset)
	const response = await worker.fetch(request, { ...env(), ASSETS: { fetch } })
	expect(fetch).toHaveBeenCalledWith(request)
	expect(response).toBe(asset)
})

test.each([
	'/status.webmanifest',
	'/ops-sw.js',
	'/ops-notifications.js',
	'/status-icon.svg',
])('serves the ops PWA asset %s on the canonical host', async (path) => {
	const request = workerRequest(`https://status.kody.build${path}`)
	const asset = new Response('asset contents')
	const fetch = vi.fn().mockResolvedValue(asset)
	expect(await worker.fetch(request, { ...env(), ASSETS: { fetch } })).toBe(
		asset,
	)
	expect(fetch).toHaveBeenCalledWith(request)
})

test.each(['status.kody.codes', 'status.kody.build'])(
	'dispatches ops subscription maintenance on %s without redirecting',
	async (host) => {
		const bindings = env()
		const response = await worker.fetch(
			workerRequest(`https://${host}/__maintenance/ops-notifications`, {
				method: 'POST',
			}),
			bindings,
		)
		expect(response.status).toBe(503)
		expect(response.headers.get('Location')).toBeNull()
		expect(bindings.ASSETS.fetch).not.toHaveBeenCalled()
	},
)

test.each(['status.kody.codes', 'status.kody.build'])(
	'handles authenticated maintenance POSTs on %s without redirecting',
	async (host) => {
		const setIncidentRetrospective = vi.fn().mockResolvedValue({
			ok: false,
			error: 'not-found',
		})
		const request = workerRequest(
			`https://${host}/__maintenance/incidents/15/retrospective`,
			{
				method: 'POST',
				headers: { Authorization: 'Bearer test-secret' },
				body: JSON.stringify({
					whatHappened: 'Probes failed.',
					impact: 'Jobs card went red.',
					timeline: [{ at: '2026-09-02T21:57:54.765Z', note: 'Opened.' }],
					cause: 'Unconfirmed.',
					whatWeDid: 'Probes recovered.',
					whatWeWillChange: 'Publish retrospectives.',
				}),
			},
		)
		const response = await worker.fetch(request, {
			...env(),
			STATUS_INCIDENT_EVENT_SECRET: 'test-secret',
			STATUS_STORE: {
				idFromName: () => ({}),
				get: () => ({ setIncidentRetrospective }),
			} as unknown as StatusWorkerEnv['STATUS_STORE'],
		})
		expect(response.status).toBe(404)
		expect(response.headers.get('Location')).toBeNull()
		await expect(response.json()).resolves.toEqual({
			ok: false,
			error: 'incident not found',
		})
		expect(setIncidentRetrospective).toHaveBeenCalledWith(
			15,
			expect.objectContaining({
				whatHappened: 'Probes failed.',
			}),
		)
	},
)
