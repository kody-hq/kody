import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import {
	ecpRunHeader,
	ecpSignatureHeader,
	parseEcpSignatureHeader,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import { callCapabilityProxy } from '../src/capability-proxy.js'
import {
	generateContextKey,
	importContextKey,
} from '../src/execution-context/client.js'
import { daemonLogLine } from '../src/execution-context/commands.js'
import {
	hopSummaryLogLine,
	parseServerTimingDurations,
	type RunHopStats,
	runScopedFetch,
	summarizeHops,
} from '../src/execution-context/daemon.js'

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

test('a delayed capability hop retries its clock-skew rejection once with a fresh signature', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: 100_000 })
	const apiUrl = 'https://api.kody.test'
	const { privateKeyJwk } = await generateContextKey()
	const attempts: Array<{
		signature: ReturnType<typeof parseEcpSignatureHeader>
		body: string
		runId: string | null
	}> = []
	const fetchFn = runScopedFetch({
		apiUrl,
		ecid: 'ec_test',
		runId: 'run_hops',
		privateKey: await importContextKey(privateKeyJwk),
		fetchFn: async (url, init) => {
			const request = new Request(url, init)
			attempts.push({
				signature: parseEcpSignatureHeader(
					request.headers.get(ecpSignatureHeader),
				),
				body: await request.text(),
				runId: request.headers.get(ecpRunHeader),
			})
			if (attempts.length === 1) {
				t.mock.timers.tick(67_000)
				return Response.json(
					{
						error: {
							code: 'execution_context_lease_invalid',
							details: { reason: 'clock_skew' },
						},
					},
					{ status: 401 },
				)
			}
			return Response.json({ result: 'ok' })
		},
	})

	assert.deepEqual(JSON.parse(await hop(fetchFn, apiUrl, 0)), { result: 'ok' })
	assert.equal(attempts.length, 2)
	const [first, second] = attempts
	assert.ok(first?.signature)
	assert.ok(second?.signature)
	assert.equal(first.signature.ts, 100_000)
	assert.equal(second.signature.ts, 167_000)
	assert.notEqual(first.signature.n, second.signature.n)
	assert.equal(first.runId, 'run_hops')
	assert.equal(second.runId, first.runId)
	assert.equal(second.body, first.body)
})

test('a prompt clock-skew rejection keeps the clock-sync message without retrying', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: 100_000 })
	const apiUrl = 'https://api.kody.test'
	const { privateKeyJwk } = await generateContextKey()
	const message = 'Sync the runner system clock and retry.'
	const send = t.mock.fn(async () =>
		Response.json(
			{
				error: {
					code: 'execution_context_lease_invalid',
					message,
					details: { reason: 'clock_skew' },
				},
			},
			{ status: 401 },
		),
	)
	const fetchFn = runScopedFetch({
		apiUrl,
		ecid: 'ec_test',
		runId: 'run_hops',
		privateKey: await importContextKey(privateKeyJwk),
		fetchFn: send,
	})

	await assert.rejects(
		callCapabilityProxy({
			apiUrl,
			token: '',
			fetchFn,
			path: ['kody', 'usageGet'],
			args: [{}],
		}),
		{ message, status: 401, code: 'execution_context_lease_invalid' },
	)
	assert.equal(send.mock.callCount(), 1)
})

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

test('serial hops reuse one connection and the run summary splits Kody time from the wire', async (t) => {
	const server = createServer((request, response) => {
		request.resume()
		request.on('end', () => {
			response.setHeader(
				'Server-Timing',
				'auth;dur=30, lease;dur=20, lease_session;dur=4, run_access;dur=5, authorize;dur=0, accountState;dur=10, operation;dur=8, dispatch;dur=7',
			)
			response.end('{"ok":true}')
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	t.after(
		() =>
			new Promise<void>((resolve) => {
				server.closeAllConnections()
				server.close(() => resolve())
			}),
	)
	const { port } = server.address() as AddressInfo
	const apiUrl = `http://127.0.0.1:${port}`
	const { privateKeyJwk } = await generateContextKey()
	const hopStats: RunHopStats = { count: 0, totalMs: 0 }
	const scoped = runScopedFetch({
		apiUrl,
		ecid: 'ec_test',
		runId: 'run_summary',
		privateKey: await importContextKey(privateKeyJwk),
		hopStats,
	})
	for (let i = 0; i < 4; i++) {
		await callCapabilityProxy({
			apiUrl,
			token: 'unused',
			fetchFn: scoped,
			path: ['kody', 'usageGet'],
			args: [{}],
		})
	}

	assert.equal(hopStats.count, 4)
	assert.deepEqual(
		hopStats.samples?.map((sample) => sample.newConnection),
		[true, false, false, false],
	)
	const summary = summarizeHops(hopStats)
	assert.equal(summary.hopNewConnections, 1)
	assert.equal(summary.hopServerP50Ms, 48)
	assert.equal(summary.hopLeaseP50Ms, 20)
	assert.equal(summary.hopAccessP50Ms, 5)
	assert.equal(summary.hopAccountP50Ms, 10)
	assert.equal(summary.hopDispatchP50Ms, 7)
	assert.equal(summary.hopAccountStateMs, 40)
	assert.equal(summary.hopOperationMs, 32)
	assert.equal(summary.hopDispatchMs, 28)
	assert.equal(summary.hopServerMs, 192)
	assert.equal(summary.hopLeaseMs, 80)
	assert.equal(summary.hopReadCount, 4)
	assert.equal(summary.hopWriteCount, 0)
	assert.equal(summary.hopSamplesDropped, 0)
	assert.equal(summary.hopOps[0]?.op, 'kody.usageGet')
	assert.equal(summary.hopOps[0]?.count, 4)
	assert.equal(summary.hopSlowest.length, 4)
	assert.ok((summary.hopMaxMs ?? -1) >= (summary.hopP50Ms ?? 0))
	assert.equal(summary.hopWireP50Ms !== undefined, true)
	const line = hopSummaryLogLine('run_summary', hopStats, 99)
	assert.match(line, /^Run run_summary finished in 99 ms: 4 hop\(s\)/)
	assert.match(line, /1 new connection\(s\)/)
	assert.match(
		line,
		/Kody p50 48 ms \(lease 20 with 4 in session, access 5, account 10, dispatch 7\)/,
	)
	assert.match(
		line,
		/slowest \d+ ms \(Kody 48, lease 20, (new|reused) connection\)/,
	)
})

test('write lease and operation are disjoint on new servers, with no arguments in op keys', async () => {
	const { privateKeyJwk } = await generateContextKey()
	const hopStats: RunHopStats = { count: 0, totalMs: 0 }
	const scoped = runScopedFetch({
		apiUrl: 'https://api.example',
		ecid: 'ec_test',
		runId: 'run_write',
		privateKey: await importContextKey(privateKeyJwk),
		hopStats,
		fetchFn: async () =>
			new Response('', {
				status: 500,
				headers: {
					'Server-Timing':
						'auth;dur=14, accountState_auth;dur=5, write_lease;dur=3, write_lease_exclusive;dur=0, operation;dur=20, dispatch;dur=18',
				},
			}),
	})
	await assert.rejects(
		callCapabilityProxy({
			apiUrl: 'https://api.example',
			token: 'unused',
			org: 'private',
			fetchFn: scoped,
			path: ['kody', 'x'.repeat(100)],
			args: ['private'],
		}),
	)
	await scoped('https://api.example/v1/capability-proxy/call?private=hidden', {
		method: 'POST',
		body: JSON.stringify({ path: ['kody', 'untrusted'], args: ['private'] }),
	})
	const summary = summarizeHops(hopStats)
	assert.equal(summary.hopWriteCount, 2)
	assert.equal(summary.hopFailedCount, 2)
	assert.equal(summary.hopServerMs, 74)
	assert.equal(summary.hopAccountStateMs, 10)
	assert.equal(summary.hopWriteLeaseMs, 6)
	assert.equal(summary.hopOperationMs, 40)
	assert.deepEqual(summary.hopOps.map(({ op }) => op).sort(), [
		'/v1/capability-proxy/call',
		'kody.' + 'x'.repeat(75),
	])
	assert.equal(summary.hopSlowest[0]?.failed, true)
})

test('parseServerTimingDurations reads dur per name and keeps the first of a name', () => {
	assert.deepEqual(
		Object.fromEntries(
			parseServerTimingDurations(
				'auth;dur=12.5, lease;desc="x";dur=3, auth;dur=99, bad;dur=-1, none',
			),
		),
		{ auth: 12.5, lease: 3 },
	)
	assert.equal(parseServerTimingDurations(null).size, 0)
})

test('hop recordings attribute time outside the session and inside storage dispatch without double counting', async () => {
	const { privateKeyJwk } = await generateContextKey()
	const hopStats: RunHopStats = { count: 0, totalMs: 0, recording: [] }
	const scoped = runScopedFetch({
		apiUrl: 'https://api.example',
		ecid: 'ec_test',
		runId: 'run_detail',
		privateKey: await importContextKey(privateKeyJwk),
		hopStats,
		fetchFn: async () =>
			new Response('', {
				headers: {
					'Server-Timing':
						'auth;dur=30, lease;dur=20, lease_session;dur=4, operation;dur=40, dispatch;dur=36, storage_authority;dur=5, storage_limit;dur=7, storage_usage;dur=8, storage_usage_meter;dur=5, storage_usage_inventory;dur=6, storage_usage_probe;dur=2, storage_set_rpc;dur=11, storage_set_setup;dur=1, storage_set_to_do_entry;dur=7, storage_set_sqlite;dur=0, storage_set_post_write;dur=1, storage_inventory_sql;dur=0.125, storage_inventory_region;dur=0;desc="WNAM", storage_inventory_primary;dur=0, storage_inventory_rows_read;dur=7, storage_inventory_d1_retries;dur=1, storage_inventory_retries;dur=2, storage_inventory_backoff;dur=450',
				},
			}),
	})
	await scoped('https://api.example/v1/capability-proxy/call', {
		method: 'POST',
		body: '{}',
	})
	const sample = hopStats.recording?.[0]
	assert.equal(sample?.serverMs, 70)
	assert.equal(sample?.leaseOutsideSessionMs, 16)
	assert.equal(sample?.leaseSessionMs, 4)
	assert.equal(sample?.dispatchMs, 36)
	assert.equal(sample?.storageAuthorityMs, 5)
	assert.equal(sample?.storageLimitMs, 7)
	assert.equal(sample?.storageUsageMs, 8)
	assert.equal(sample?.storageUsageMeterMs, 5)
	assert.equal(sample?.storageUsageInventoryMs, 6)
	assert.equal(sample?.storageUsageProbeMs, 2)
	assert.equal(sample?.storageSetRpcMs, 11)
	assert.equal(sample?.storageSetSetupMs, 1)
	assert.equal(sample?.storageSetToDoEntryMs, 7)
	assert.equal(sample?.storageSetSqliteMs, 0)
	assert.equal(sample?.storageSetPostWriteMs, 1)
	assert.equal(sample?.storageInventorySqlMs, 0.125)
	assert.equal(sample?.storageInventoryRegion, 'WNAM')
	assert.equal(sample?.storageInventoryPrimary, false)
	assert.equal(sample?.storageInventoryRowsRead, 7)
	assert.equal(sample?.storageInventoryD1RetryCount, 1)
	assert.equal(sample?.storageInventoryRetryCount, 2)
	assert.equal(sample?.storageInventoryBackoffMs, 450)
})

test('runScopedFetch retries once on a pre-send connect timeout and does not retry unknown-sent or aborted errors', async () => {
	const { ConnectTimeoutError } = await import('../src/network-error.js')
	const { privateKeyJwk } = await generateContextKey()
	const privateKey = await importContextKey(privateKeyJwk)

	// 1. Pre-send connect timeout on package-graph retries once and succeeds.
	let graphAttempts = 0
	const graphScoped = runScopedFetch({
		apiUrl: 'https://api.example',
		ecid: 'ec_test',
		runId: 'run_retry_ok',
		privateKey,
		fetchFn: async () => {
			graphAttempts += 1
			if (graphAttempts === 1) {
				throw new ConnectTimeoutError(
					10_000,
					'/v1/local-execute/package-graph',
					[
						{ address: '192.0.2.1', family: 4 },
						{ address: '2001:db8::1', family: 6 },
					],
				)
			}
			return new Response(JSON.stringify({ modules: [] }), { status: 200 })
		},
	})
	const graphRes = await graphScoped(
		'https://api.example/v1/local-execute/package-graph',
		{ method: 'POST', body: '{}' },
	)
	assert.equal(graphRes.status, 200)
	assert.equal(graphAttempts, 2)

	// 2. Stops after one retry when the second connect also times out.
	let doubleTimeoutAttempts = 0
	const doubleTimeoutScoped = runScopedFetch({
		apiUrl: 'https://api.example',
		ecid: 'ec_test',
		runId: 'run_retry_twice',
		privateKey,
		fetchFn: async () => {
			doubleTimeoutAttempts += 1
			throw new ConnectTimeoutError(10_000, '/v1/capability-proxy/call')
		},
	})
	await assert.rejects(
		() =>
			doubleTimeoutScoped('https://api.example/v1/capability-proxy/call', {
				method: 'POST',
				body: '{}',
			}),
		/did not connect within 10000ms/,
	)
	assert.equal(doubleTimeoutAttempts, 2)

	// 3. Unknown-sent socket failure is never retried.
	let socketAttempts = 0
	const socketScoped = runScopedFetch({
		apiUrl: 'https://api.example',
		ecid: 'ec_test',
		runId: 'run_no_retry_unknown',
		privateKey,
		fetchFn: async () => {
			socketAttempts += 1
			throw new TypeError('fetch failed', {
				cause: Object.assign(new Error('socket'), { code: 'UND_ERR_SOCKET' }),
			})
		},
	})
	await assert.rejects(
		() =>
			socketScoped('https://api.example/v1/capability-proxy/call', {
				method: 'POST',
				body: '{}',
			}),
		/UND_ERR_SOCKET/,
	)
	assert.equal(socketAttempts, 1)

	// 4. Aborted run does not retry a connect timeout.
	const abortController = new AbortController()
	let abortedAttempts = 0
	const abortedScoped = runScopedFetch({
		apiUrl: 'https://api.example',
		ecid: 'ec_test',
		runId: 'run_no_retry_aborted',
		privateKey,
		signal: abortController.signal,
		fetchFn: async () => {
			abortedAttempts += 1
			abortController.abort()
			throw new ConnectTimeoutError(10_000, '/v1/capability-proxy/call')
		},
	})
	await assert.rejects(
		() =>
			abortedScoped('https://api.example/v1/capability-proxy/call', {
				method: 'POST',
				body: '{}',
			}),
		/did not connect within 10000ms/,
	)
	assert.equal(abortedAttempts, 1)
})
