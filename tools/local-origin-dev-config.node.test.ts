import { expect, test } from 'vitest'
import {
	localE2eViteCacheDir,
	localGeneratedConfigBasename,
} from './local-origin-dev-config.ts'

test('localGeneratedConfigBasename isolates dev, default e2e, and custom-port e2e configs', () => {
	expect(localGeneratedConfigBasename({})).toBe(
		'wrangler-local-dev.generated.json',
	)
	expect(
		localGeneratedConfigBasename({
			KODY_E2E_WEB_SERVER: '1',
		}),
	).toBe('wrangler-local-e2e.generated.json')
	expect(
		localGeneratedConfigBasename({
			KODY_E2E_WEB_SERVER: '1',
			PLAYWRIGHT_PORT: '3847',
		}),
	).toBe('wrangler-local-e2e.generated.json')
	expect(
		localGeneratedConfigBasename({
			KODY_E2E_WEB_SERVER: '1',
			PLAYWRIGHT_PORT: '44761',
		}),
	).toBe('wrangler-local-e2e-44761.generated.json')
	expect(
		localGeneratedConfigBasename({
			KODY_E2E_WEB_SERVER: '1',
			PLAYWRIGHT_PORT: '../escape',
		}),
	).toBe('wrangler-local-e2e.generated.json')
})

test('localE2eViteCacheDir isolates non-default PLAYWRIGHT_PORT runs', () => {
	expect(localE2eViteCacheDir({})).toBe('node_modules/.vite-e2e')
	expect(localE2eViteCacheDir({ PLAYWRIGHT_PORT: '3847' })).toBe(
		'node_modules/.vite-e2e',
	)
	expect(localE2eViteCacheDir({ PLAYWRIGHT_PORT: '44761' })).toBe(
		'node_modules/.vite-e2e-44761',
	)
	expect(localE2eViteCacheDir({ PLAYWRIGHT_PORT: 'not-a-port' })).toBe(
		'node_modules/.vite-e2e',
	)
})
