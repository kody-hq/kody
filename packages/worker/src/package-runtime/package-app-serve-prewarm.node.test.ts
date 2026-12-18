import {
	mockModule,
	seedFixture,
	serveHelloWorld,
} from './package-app-serve-mocks.test.support.ts'
import { CredentialClientError } from '#worker/credentials/credential-client.ts'
import { expect, test, vi } from 'vitest'

test('prewarming starts only the wrapper of the opted-in serving revision', async () => {
	const kodyId = 'prewarm-opted-in-app'
	seedFixture({ kodyId, app: { entry: './src/app.ts', prewarm: true } })
	const authoredFetch = vi.fn()
	const prewarm = vi.fn(async () => {})
	const writeDataPoint = vi.fn()
	mockModule.buildPackageAppWorker.mockResolvedValue({
		entrypointName: 'PackageAppWorker',
		visit: { ticket: null, nonce: null },
		stub: { getEntrypoint: () => ({ fetch: authoredFetch, prewarm }) },
	})
	const response = await serveHelloWorld({
		kodyId,
		init: { method: 'HEAD' },
		outsider: {},
		env: { USAGE_EVENTS: { writeDataPoint } },
		prewarmCommit: 'commit-1',
	})
	expect(response.status).toBe(204)
	expect(prewarm).toHaveBeenCalledTimes(1)
	expect(authoredFetch).not.toHaveBeenCalled()
	expect(writeDataPoint).not.toHaveBeenCalled()
})

test.each([
	[undefined, 'commit-1'],
	[false, 'commit-1'],
	[true, 'superseded-commit'],
] as const)(
	'prewarming %s for %s never builds an ineligible revision',
	async (prewarm, commit) => {
		const kodyId = `prewarm-ineligible-${String(prewarm)}`
		seedFixture({ kodyId, app: { entry: './src/app.ts', prewarm } })
		mockModule.buildPackageAppWorker.mockClear()
		const response = await serveHelloWorld({
			kodyId,
			init: { method: 'HEAD' },
			outsider: {},
			prewarmCommit: commit,
		})
		expect(response.status).toBe(404)
		expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled()
	},
)

test('prewarming a required executor credential app does not read or open visitor credentials', async () => {
	const kodyId = 'prewarm-required-executor'
	seedFixture({ kodyId, app: { entry: './src/app.ts', prewarm: true } })
	mockModule.loadPublishedCredentialNeeds.mockResolvedValue([
		{
			key: 'calendar',
			kind: 'oauth',
			provider: 'google',
			description: 'Read the calendar',
			supplier: 'executor',
			required: true,
			multiple: false,
		},
	])
	mockModule.openCredentialClient.mockRejectedValue(
		new CredentialClientError({
			code: 'credential_unbound',
			message: 'No credential is mapped.',
			retryWith: [],
		}),
	)
	const fetch = vi.fn()
	const prewarm = vi.fn(async () => {})
	mockModule.buildPackageAppWorker.mockResolvedValue({
		entrypointName: 'PackageAppWorker',
		visit: { ticket: null, nonce: null },
		stub: { getEntrypoint: () => ({ fetch, prewarm }) },
	})
	const request = { kodyId, init: { method: 'HEAD' }, outsider: {} }
	expect(
		(await serveHelloWorld({ ...request, prewarmCommit: 'commit-1' })).status,
	).toBe(204)
	expect(prewarm).toHaveBeenCalledOnce()
	expect(fetch).not.toHaveBeenCalled()
	expect(mockModule.loadPublishedCredentialNeeds).not.toHaveBeenCalled()
	expect(mockModule.openCredentialClient).not.toHaveBeenCalled()

	expect((await serveHelloWorld(request)).status).toBe(302)
	expect(mockModule.openCredentialClient).toHaveBeenCalledOnce()
	expect(fetch).not.toHaveBeenCalled()
})
