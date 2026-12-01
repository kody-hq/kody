import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import {
	generateContextKey,
	importContextKey,
} from '../src/execution-context/client.js'
import { daemonLogLine } from '../src/execution-context/commands.js'
import { runScopedFetch } from '../src/execution-context/daemon.js'

async function hopServer(holdMs: number) {
	let inflight = 0
	let maxInflight = 0
	const closed: Array<string> = []
	const server = createServer((request: IncomingMessage, response) => {
		inflight += 1
		maxInflight = Math.max(maxInflight, inflight)
		request.resume()
		const timer = setTimeout(() => {
			inflight -= 1
			response.end('{"ok":true}')
		}, holdMs)
		response.on('close', () => {
			if (!response.writableFinished) {
				clearTimeout(timer)
				inflight -= 1
				closed.push(request.url ?? '')
			}
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	return {
		apiUrl: `http://127.0.0.1:${port}`,
		stats: () => ({ maxInflight, closed }),
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections()
				server.close(() => resolve())
			}),
	}
}

async function scopedFor(apiUrl: string, signal?: AbortSignal) {
	const { privateKeyJwk } = await generateContextKey()
	return runScopedFetch({
		apiUrl,
		ecid: 'ec_test',
		runId: 'run_hops',
		privateKey: await importContextKey(privateKeyJwk),
		...(signal ? { signal } : {}),
	})
}

const hop = (fetchFn: typeof fetch, apiUrl: string, i: number) =>
	fetchFn(`${apiUrl}/v1/capability-proxy/call?i=${i}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ path: ['kody', 'usageGet'], args: [{}] }),
	}).then((response) => response.text())

test('six parallel hops from one run overlap instead of queueing on one connection', async (t) => {
	const server = await hopServer(300)
	t.after(server.close)
	// Node 26.5 global fetch sent POSTs one at a time over one HTTP/2 session.
	// Hops must not depend on it, so a global fetch that serializes changes nothing.
	const realFetch = globalThis.fetch
	let tail: Promise<unknown> = Promise.resolve()
	globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
		const next = tail.then(() => realFetch(...args))
		tail = next.catch(() => {})
		return next
	}) as typeof fetch
	t.after(() => {
		globalThis.fetch = realFetch
	})
	const scoped = await scopedFor(server.apiUrl)
	const startedAt = Date.now()
	await Promise.all(
		[0, 1, 2, 3, 4, 5].map((i) => hop(scoped, server.apiUrl, i)),
	)
	const wallMs = Date.now() - startedAt
	assert.equal(server.stats().maxInflight, 6)
	assert.ok(wallMs < 300 * 3, `6 parallel hops took ${wallMs}ms`)
})

test('two runs hopping at once do not share one queue', async (t) => {
	const server = await hopServer(300)
	t.after(server.close)
	const [a, b] = await Promise.all([
		scopedFor(server.apiUrl),
		scopedFor(server.apiUrl),
	])
	const startedAt = Date.now()
	await Promise.all(
		[0, 1, 2, 3, 4, 5].map((i) => hop(i % 2 ? a : b, server.apiUrl, i)),
	)
	assert.equal(server.stats().maxInflight, 6)
	assert.ok(Date.now() - startedAt < 300 * 3)
})

test('cancelling a run aborts its hops still in flight', async (t) => {
	const server = await hopServer(30_000)
	t.after(server.close)
	const run = new AbortController()
	const scoped = await scopedFor(server.apiUrl, run.signal)
	const hops = [0, 1, 2].map((i) =>
		hop(scoped, server.apiUrl, i).then(
			() => 'finished',
			(error: unknown) => (error as Error).name,
		),
	)
	await new Promise((resolve) => setTimeout(resolve, 100))
	const abortedAt = Date.now()
	run.abort()
	const outcomes = await Promise.all(hops)
	assert.ok(Date.now() - abortedAt < 1_000)
	assert.ok(outcomes.every((outcome) => outcome !== 'finished'))
	for (let i = 0; i < 50 && server.stats().closed.length < 3; i++) {
		await new Promise((resolve) => setTimeout(resolve, 20))
	}
	assert.equal(server.stats().closed.length, 3)
})

test('daemon log lines start with an ISO-8601 timestamp', () => {
	const line = daemonLogLine(
		'Running run_1 for someone.',
		new Date('2026-12-01T18:00:00.000Z'),
	)
	assert.equal(line, '2026-12-01T18:00:00.000Z Running run_1 for someone.')
	assert.match(
		daemonLogLine('Connected.'),
		/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /,
	)
})
