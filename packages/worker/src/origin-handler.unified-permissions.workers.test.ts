import { createHmac } from 'node:crypto'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { originWorkerHandler } from './origin-handler.ts'

const previewOrigin = 'https://0123abcd-kody-production.kody-a99.workers.dev'
const directOrigin = 'https://kody-production.kody-a99.workers.dev'
const maintenancePath = '/__maintenance/unified-permissions'

async function fetchProduction(request: Request) {
	const fetch = originWorkerHandler.fetch
	if (!fetch) throw new Error('Expected the origin fetch handler.')
	const ctx = createExecutionContext()
	const response = await fetch(
		request,
		{
			...env,
			APP_BASE_URL: 'https://kody.codes',
			SENTRY_ENVIRONMENT: 'production',
			WRANGLER_IS_LOCAL_DEV: 'false',
		},
		ctx,
	)
	await waitOnExecutionContext(ctx)
	return response
}

test('the canonical product host reaches the authenticated operator endpoint', async () => {
	const url = 'https://kody.codes' + maintenancePath
	const unauthorized = await fetchProduction(
		new Request(url, { method: 'POST' }),
	)
	expect(unauthorized.status).toBe(401)

	const bearer = createHmac('sha256', env.COOKIE_SECRET)
		.update('unified-permissions-maintenance-v1')
		.digest('hex')
	const authenticated = await fetchProduction(
		new Request(url, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${bearer}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ verify: true }),
		}),
	)
	expect(authenticated.status).toBe(400)
	await expect(authenticated.json()).resolves.toEqual({
		ok: false,
		error: 'Verify requires one org and cannot apply grants.',
	})
})

test('worker version URLs cannot invoke the operator endpoint', async () => {
	for (const request of [
		new Request(previewOrigin + maintenancePath),
		new Request(previewOrigin + maintenancePath, { method: 'POST' }),
		new Request(directOrigin + maintenancePath, { method: 'POST' }),
		new Request(previewOrigin + '/__maintenance/reindex-capabilities', {
			method: 'POST',
		}),
	]) {
		const response = await fetchProduction(request)
		expect(response.status).toBe(404)
		await expect(response.json()).resolves.toEqual({ error: 'not_found' })
	}
})
