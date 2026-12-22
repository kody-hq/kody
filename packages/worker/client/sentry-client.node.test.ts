import { afterEach, expect, test, vi } from 'vitest'

afterEach(() => {
	vi.unstubAllGlobals()
	vi.resetModules()
})

const config = {
	dsn: 'https://key@o1.ingest.sentry.io/2',
	environment: 'test',
	tunnel: '/sentry-tunnel',
	release: 'test-release',
}

async function setup(content: string | null) {
	const idle = vi.fn<(callback: () => void) => void>()
	vi.stubGlobal('requestIdleCallback', idle)
	vi.stubGlobal(
		'window',
		Object.assign(new EventTarget(), {
			location: new URL('https://kody.codes/'),
		}),
	)
	const doc = {
		querySelector: () => (content ? { getAttribute: () => content } : null),
	} as unknown as Document
	const sdk = { initBrowserSentry: vi.fn(), captureBrowserException: vi.fn() }
	const load = vi.fn(async () => sdk)
	const { initSentryClient, captureClientException } =
		await import('./sentry-client.ts')
	const enabled = initSentryClient(doc, load)
	return { enabled, idle, load, sdk, captureClientException }
}

test('without a config the browser never requests the SDK', async () => {
	const { enabled, idle, load, captureClientException } = await setup(null)
	captureClientException(new Error('local error'))
	expect(enabled).toBe(false)
	expect(idle).not.toHaveBeenCalled()
	expect(load).not.toHaveBeenCalled()
})

test('the browser waits for idle before loading the SDK on a healthy page', async () => {
	const { enabled, idle, load, sdk } = await setup(JSON.stringify(config))
	expect(enabled).toBe(true)
	expect(load).not.toHaveBeenCalled()
	idle.mock.calls[0]![0]()
	await vi.waitFor(() =>
		expect(sdk.initBrowserSentry).toHaveBeenCalledExactlyOnceWith(config),
	)
	expect(sdk.captureBrowserException).not.toHaveBeenCalled()
})

test('an early error starts loading immediately and is reported once even if idle fires during loading', async () => {
	const { idle, load, sdk, captureClientException } = await setup(
		JSON.stringify(config),
	)
	const error = new Error('failed to hydrate')
	const context = { componentStack: 'Home' }
	captureClientException(error, context)
	expect(load).toHaveBeenCalledOnce()
	idle.mock.calls[0]![0]()
	await vi.waitFor(() =>
		expect(sdk.captureBrowserException).toHaveBeenCalledExactlyOnceWith(
			error,
			context,
		),
	)
	expect(load).toHaveBeenCalledOnce()
	expect(sdk.initBrowserSentry).toHaveBeenCalledExactlyOnceWith(config)

	const later = new Error('failed to open library')
	captureClientException(later)
	expect(sdk.captureBrowserException).toHaveBeenCalledTimes(2)
	expect(sdk.captureBrowserException).toHaveBeenLastCalledWith(later, undefined)
})
