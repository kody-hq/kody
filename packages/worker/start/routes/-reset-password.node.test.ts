import { expect, test, vi } from 'vitest'

const { readWebsiteAuthProviders } = vi.hoisted(() => ({
	readWebsiteAuthProviders: vi.fn(),
}))

vi.mock('#start/server/auth-mutations', () => ({ readWebsiteAuthProviders }))
vi.mock('../pages/reset-password.tsx', () => ({
	ResetPasswordRoute: () => null,
}))

const { Route } = await import('./reset-password.tsx')
const routeLoader = Route.options.loader
if (typeof routeLoader !== 'function')
	throw new Error('Expected a route loader')
const load = routeLoader

function loadWith(abortController = new AbortController()) {
	return load({ abortController } as Parameters<typeof load>[0])
}

test('loads the Turnstile key with the route', async () => {
	readWebsiteAuthProviders.mockResolvedValueOnce({
		turnstileSiteKey: 'site-key',
	})
	const abortController = new AbortController()
	await expect(loadWith(abortController)).resolves.toEqual({
		turnstileSiteKey: 'site-key',
	})
	expect(readWebsiteAuthProviders).toHaveBeenCalledWith({
		signal: abortController.signal,
	})
})

test('renders without a Turnstile key when no key is configured or the lookup fails', async () => {
	readWebsiteAuthProviders.mockResolvedValueOnce({ turnstileSiteKey: null })
	readWebsiteAuthProviders.mockRejectedValueOnce(new Error('lookup failed'))
	await expect(loadWith()).resolves.toEqual({ turnstileSiteKey: null })
	await expect(loadWith()).resolves.toEqual({ turnstileSiteKey: null })
})

test('does not turn cancellation into a successful loader response', async () => {
	const abortController = new AbortController()
	abortController.abort()
	readWebsiteAuthProviders.mockRejectedValueOnce(abortController.signal.reason)
	await expect(loadWith(abortController)).rejects.toBe(
		abortController.signal.reason,
	)
})
