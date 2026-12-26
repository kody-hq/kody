import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import {
	callCapabilityProxy,
	capabilityProxyFetch,
	createCapabilityProxyFetch,
} from '../src/capability-proxy.js'
import { withLocalExecuteRunRecord } from '../src/local-execute-run-record.js'
import { fetchLocalPackageGraph } from '../src/local-package-graph.js'
import type { ToolCallResult } from '../src/tool-result.js'

const token = 'kody_at_test'
const ok: ToolCallResult = { content: [{ type: 'text', text: 'done' }] }
const shim = { name: '.__kody_virtual__/runtime.js', esModule: 'export {}\n' }

type Seen = { path: string; socket: Socket; acceptEncoding: string | undefined }

async function withKodyServer(
	run: (input: { apiUrl: string; seen: Array<Seen> }) => Promise<void>,
): Promise<void> {
	const seen: Array<Seen> = []
	const server = createServer((request, response) => {
		request.resume()
		request.on('end', () => {
			const path = request.url?.split('/').at(-1) ?? ''
			const acceptEncoding = request.headers['accept-encoding']
			seen.push({ path, socket: request.socket, acceptEncoding })
			const payload = Buffer.from(
				JSON.stringify(
					path === 'package-graph'
						? { imports: [], warnings: [], modules: [shim] }
						: path === 'call'
							? { result: { ok: true } }
							: { runId: 'run-1' },
				),
			)
			const gzip = path === 'package-graph' && acceptEncoding?.includes('gzip')
			response.writeHead(200, {
				'content-type': 'application/json',
				...(gzip ? { 'content-encoding': 'gzip' } : {}),
			})
			response.end(gzip ? gzipSync(payload) : payload)
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	try {
		await run({ apiUrl: `http://127.0.0.1:${port}`, seen })
	} finally {
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
}

const code = 'export default async function main() {}'

// First in this file: the shared sender is created once per process.
test('a local run falls back to global fetch where the shared sender refuses to start', async () => {
	const versions = Object.getOwnPropertyDescriptor(process, 'versions')!
	const previous = process.env.NODE_USE_ENV_PROXY
	Object.defineProperty(process, 'versions', {
		...versions,
		value: { ...process.versions, node: '22.20.0' },
	})
	process.env.NODE_USE_ENV_PROXY = '1'
	try {
		assert.throws(() => capabilityProxyFetch(), /cannot route CapabilityProxy/)
		await withKodyServer(async ({ apiUrl, seen }) => {
			const warnings: Array<string> = []
			const result = await withLocalExecuteRunRecord(
				{ apiUrl, token, onWarning: (message) => warnings.push(message) },
				async () => {
					const graph = await fetchLocalPackageGraph({ apiUrl, token, code })
					assert.deepEqual(graph.modules, [shim])
					return ok
				},
			)
			assert.equal(result, ok)
			assert.deepEqual(warnings, [])
			assert.deepEqual(seen.map(({ path }) => path).sort(), [
				'finish',
				'package-graph',
				'runs',
			])
		})
	} finally {
		Object.defineProperty(process, 'versions', versions)
		if (previous === undefined) delete process.env.NODE_USE_ENV_PROXY
		else process.env.NODE_USE_ENV_PROXY = previous
	}
})

test('capability calls and the finish report reuse the connections a local run already opened', async () => {
	await withKodyServer(async ({ apiUrl, seen }) => {
		await withLocalExecuteRunRecord({ apiUrl, token }, async () => {
			const graph = await fetchLocalPackageGraph({ apiUrl, token, code })
			assert.deepEqual(graph.modules, [shim])
			while (seen.length < 2) await sleep(5)
			await sleep(50)
			// Two at once need both the begin and the package-graph connection.
			const call = () =>
				callCapabilityProxy({
					apiUrl,
					token,
					path: ['kody', 'emailSend'],
					args: [{}],
				})
			await Promise.all([call(), call()])
			return ok
		})
		const opened = new Set(seen.slice(0, 2).map(({ socket }) => socket))
		assert.deepEqual(
			seen.slice(2).map(({ path, socket }) => [path, opened.has(socket)]),
			[
				['call', true],
				['call', true],
				['finish', true],
			],
		)
		assert.match(
			seen.find(({ path }) => path === 'package-graph')?.acceptEncoding ?? '',
			/gzip/,
		)
	})
})

test('a warning callback that throws does not end the run', async () => {
	const result = await withLocalExecuteRunRecord(
		{
			apiUrl: 'https://api.kody.test',
			token,
			fetchFn: async () => new Response(null, { status: 500 }),
			onWarning: () => {
				throw new Error('warning failed')
			},
		},
		async () => {
			await sleep(20)
			return ok
		},
	)
	assert.equal(result, ok)
})

test('the finish report is sent once on a new connection after the server closed the idle ones', async () => {
	await withKodyServer(async ({ apiUrl, seen }) => {
		const warnings: Array<string> = []
		await withLocalExecuteRunRecord(
			{ apiUrl, token, onWarning: (message) => warnings.push(message) },
			async () => {
				await fetchLocalPackageGraph({ apiUrl, token, code })
				while (seen.length < 2) await sleep(5)
				await sleep(50)
				for (const { socket } of seen) socket.end()
				await sleep(50)
				return ok
			},
		)
		assert.deepEqual(warnings, [])
		assert.equal(seen.filter(({ path }) => path === 'finish').length, 1)
		assert.equal(new Set(seen.map(({ socket }) => socket)).size, 3)
	})
})

test('the shared sender gunzips only when the caller asked for gzip', async () => {
	const packed = gzipSync('packed')
	const server = createServer((_request, response) => {
		// Content codings are case-insensitive.
		response.writeHead(200, { 'content-encoding': 'GZip' }).end(packed)
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	const send = createCapabilityProxyFetch({ useEnvProxy: false })
	try {
		const asked = await send(url, { headers: { 'accept-encoding': 'gzip' } })
		assert.equal(await asked.text(), 'packed')
		const unasked = await send(url)
		assert.deepEqual(Buffer.from(await unasked.arrayBuffer()), packed)
	} finally {
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
})
