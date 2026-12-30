import { expect, test } from 'vitest'
import { queryWorkerObservability } from './worker-observability.ts'

function query(response: Response) {
	return queryWorkerObservability({
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'test-account',
			CLOUDFLARE_OBSERVABILITY_READ_TOKEN: 'test',
		},
		queryId: 'feed-test',
		fromMs: 0,
		toMs: 100,
		limit: 100,
		filters: [],
		fetcher: { fetch: async () => response } as unknown as Fetcher,
	})
}

test('only an explicit empty event list represents a quiet window', async () => {
	const result = { events: { events: [] } }
	await expect(
		query(Response.json({ success: true, errors: [], result })),
	).resolves.toEqual({ kind: 'ok', events: [] })
	for (const response of [
		Response.json({ success: false, result, errors: [{ message: 'private' }] }),
		Response.json({ success: true, result: { events: {} } }),
		Response.json({ result }),
		Response.json({ result, errors: [{ message: 'private' }] }),
		Response.json({ success: true, result, errors: [{ message: 'private' }] }),
		Response.json({ success: true, result, errors: 'private' }),
		new Response(null, { status: 204 }),
	]) {
		await expect(query(response)).resolves.toEqual({
			kind: 'query_failed',
			status: response.status,
			body: null,
		})
	}
})
