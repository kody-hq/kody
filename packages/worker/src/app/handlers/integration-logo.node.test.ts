import { beforeEach, expect, test, vi } from 'vitest'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadFittedPlatformOauthAppLogo } from '#worker/integrations/platform-app-logo.ts'
import { getPlatformOauthAppBySlug } from '#worker/integrations/platform-apps.ts'
import { getOauthApp } from '#worker/integrations/service.ts'
import { loadFittedUserOauthAppLogo } from '#worker/integrations/user-oauth-app-logo.ts'
import { createIntegrationLogoHandler } from './integration-logo.ts'

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: vi.fn(async () => null),
}))
vi.mock('#worker/integrations/platform-apps.ts', () => ({
	getPlatformOauthAppBySlug: vi.fn(async () => null),
}))
vi.mock('#worker/integrations/platform-app-logo.ts', () => ({
	loadFittedPlatformOauthAppLogo: vi.fn(),
}))
vi.mock('#worker/integrations/service.ts', () => ({ getOauthApp: vi.fn() }))
vi.mock('#worker/integrations/user-oauth-app-logo.ts', () => ({
	loadFittedUserOauthAppLogo: vi.fn(),
}))

const env = { APP_DB: {} } as Env
function readLogo() {
	return createIntegrationLogoHandler(env)({
		request: new Request('https://kody.example/integrations/logos/example'),
		params: { integrationSlug: 'example' },
	})
}

function logo(cacheControl: string) {
	return {
		body: new Response('logo').body!,
		size: 4,
		contentType: 'image/png',
		httpEtag: '"example"',
		cacheControl,
	}
}

beforeEach(() => {
	vi.clearAllMocks()
})

test('a private logo is resolved and loaded under the personal org, not the person id', async () => {
	vi.mocked(readAuthenticatedAppUser).mockResolvedValueOnce({
		mcpUser: { userId: 'person-id' },
		request: { org: { id: 'personal-org-id' } },
	} as never)
	const app = { logoKey: 'private-key', slug: 'example' }
	vi.mocked(getOauthApp).mockResolvedValueOnce(app as never)
	vi.mocked(loadFittedUserOauthAppLogo).mockResolvedValueOnce(
		logo('private, no-store'),
	)
	const response = await readLogo()
	expect(getOauthApp).toHaveBeenCalledWith({
		env,
		userId: 'personal-org-id',
		slug: 'example',
	})
	expect(loadFittedUserOauthAppLogo).toHaveBeenCalledWith({
		db: env.APP_DB,
		env,
		userId: 'personal-org-id',
		app,
	})
	expect(response.status).toBe(200)
	expect(response.headers.get('cache-control')).toBe('private, no-store')
	expect(await response.text()).toBe('logo')
})

test('anonymous requests never look up a private app', async () => {
	expect((await readLogo()).status).toBe(404)
	expect(getOauthApp).not.toHaveBeenCalled()
	expect(loadFittedUserOauthAppLogo).not.toHaveBeenCalled()
})

test('a public platform logo takes precedence, including for a disabled integration', async () => {
	vi.mocked(getPlatformOauthAppBySlug).mockResolvedValueOnce({
		logoKey: 'platform-key',
		enabled: false,
	} as never)
	vi.mocked(loadFittedPlatformOauthAppLogo).mockResolvedValueOnce(
		logo('public, max-age=60'),
	)
	const response = await readLogo()
	expect(getPlatformOauthAppBySlug).toHaveBeenCalledWith({
		db: env.APP_DB,
		slug: 'example',
		includeDisabled: true,
	})
	expect(response.headers.get('cache-control')).toBe('public, max-age=60')
	expect(await response.text()).toBe('logo')
	expect(readAuthenticatedAppUser).not.toHaveBeenCalled()
	expect(getOauthApp).not.toHaveBeenCalled()
})
