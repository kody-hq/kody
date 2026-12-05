import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { DevEvent } from '../src/dev/dev-events.js'
import { waitFor, withDevServer } from './dev-server-harness.js'

const cookieApp = `import { packageContext } from 'kody:runtime'

export default {
  async fetch(request: Request): Promise<Response> {
    const headers = new Headers({ 'content-type': 'application/json' })
    headers.append('set-cookie', 'session=abc; Path=/; HttpOnly')
    headers.append('set-cookie', packageContext.cookiePrefix + 'theme=dark; Path=/')
    return new Response(
      JSON.stringify({ prefix: packageContext.cookiePrefix, cookie: request.headers.get('cookie') }),
      { headers },
    )
  },
}
`

test('kody dev keeps only packageContext.cookiePrefix cookies like the app host, and warns about the rest', async () => {
	await withDevServer(
		async ({ server, events }) => {
			const first = await server.fetchPath('/')
			const { prefix } = JSON.parse(first.body) as { prefix: string }
			const page = await server.fetchPath('/login', {
				headers: { cookie: `session=abc; ${prefix}theme=dark` },
			})
			const body = JSON.parse(page.body) as { cookie: string | null }
			assert.equal(body.cookie, `${prefix}theme=dark`)
			assert.equal(page.headers['set-cookie'], `${prefix}theme=dark; Path=/`)
			const dropped = await waitFor(
				async () =>
					events.find(
						(event): event is Extract<DevEvent, { type: 'cookie_dropped' }> =>
							event.type === 'cookie_dropped' &&
							event.request?.path === '/login',
					),
				'a cookie_dropped event for /login',
			)
			assert.deepEqual(dropped, {
				type: 'cookie_dropped',
				cookies: ['session'],
				request: { id: dropped.request!.id, method: 'GET', path: '/login' },
				path: null,
			})
			assert.ok(
				server
					.status()
					.serverErrors.some((error) =>
						/Dropped Set-Cookie "session".*\(\/login\)$/.test(error.message),
					),
				'kody app check sees the drop through status().serverErrors',
			)
		},
		{
			prepare: async (root) => {
				await writeFile(join(root, 'app/entry.ts'), cookieApp)
			},
		},
	)
})
