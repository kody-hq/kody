import { env } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { platformWorkerHealthPath } from '@kody-internal/shared/platform-worker.ts'
import platformWorker from './platform-worker.ts'

test('the platform Worker exposes health but no other routes on workers.dev in production', async () => {
	const platformEnv = {
		...env,
		APP_BASE_URL: 'https://app.kody.test',
		APP_COMMIT_SHA: ' test-commit ',
		COOKIE_SECRET: 'test-cookie-secret',
		SENTRY_ENVIRONMENT: 'production',
		WRANGLER_IS_LOCAL_DEV: 'false',
	} as Env
	const origin = 'https://platform.example.workers.dev'
	const fetch = (path: string) =>
		platformWorker.fetch!(
			new Request(`${origin}${path}`) as Request<
				unknown,
				IncomingRequestCfProperties
			>,
			platformEnv,
		)

	const health = await fetch(platformWorkerHealthPath)
	expect(health.status).toBe(200)
	expect(await health.json()).toEqual({
		status: 'ok',
		commitSha: 'test-commit',
		cookieSecretConfigured: true,
	})

	const denied = await fetch('/')
	expect(denied.status).toBe(404)
	expect(denied.headers.get('Cache-Control')).toBe('no-store')
	expect(await denied.json()).toEqual({ error: 'not_found' })
})
