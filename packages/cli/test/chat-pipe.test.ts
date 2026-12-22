import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { message, page, room } from './chat-api.js'

test(
	'a tail exits quietly when its consumer closes or stops reading the pipe',
	{
		skip:
			process.platform === 'win32' &&
			'Windows has no POSIX SIGINT delivery to a child',
	},
	async (t) => {
		let events = [message(1)]
		const server = createServer((request, response) => {
			request.resume()
			response.setHeader('content-type', 'application/json')
			if (request.url === '/openapi.json') {
				response.end(
					JSON.stringify({
						paths: {
							'/test/{room_id}/events': { post: { operationId: 'chatRead' } },
						},
					}),
				)
			} else if (request.url === `/test/${room.id}/events?org=acme`) {
				response.end(JSON.stringify(page(events, events.length)))
			} else {
				response.writeHead(404).end()
			}
		})
		t.after(() => {
			server.closeAllConnections()
			server.close()
		})
		server.listen(0, '127.0.0.1')
		await once(server, 'listening')
		const { port } = server.address() as AddressInfo

		for (const mode of ['closed', 'stalled']) {
			if (mode === 'stalled')
				events = Array.from({ length: 25 }, (_, i) =>
					message(i + 1, 'a'.repeat(15_000)),
				)
			const child = spawn(
				process.execPath,
				[
					'--import',
					'tsx',
					'--import',
					'./test/isolate-cli-env.ts',
					'./src/bin.ts',
					'chat',
					'tail',
					room.id,
					'--json',
					'--org',
					'acme',
					'--token',
					'pipe-test-only',
					'--api-url',
					`http://127.0.0.1:${port}`,
					...(mode === 'closed' ? ['--once'] : []),
				],
				{
					cwd: new URL('..', import.meta.url),
					env: {
						...process.env,
						KODY_SKIP_GIT_HELPER_REFRESH: '1',
						KODY_SKIP_SKILL_REFRESH: '1',
					},
					timeout: 15_000,
					killSignal: 'SIGKILL',
				},
			)
			const exited = once(child, 'exit')
			let errors = ''
			child.stderr.on('data', (chunk) => {
				errors += chunk
			})
			if (mode === 'closed') child.stdout.destroy()
			else {
				child.stdout.pause()
				await once(child.stdout, 'readable')
				child.kill('SIGINT')
			}
			const [code, signal] = await exited
			child.stdout.destroy()
			assert.equal(signal, null, errors)
			assert.equal(code, mode === 'closed' ? 0 : 130, errors)
			assert.equal(errors, '')
		}
	},
)
