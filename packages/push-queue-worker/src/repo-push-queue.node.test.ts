import { expect, test } from 'vitest'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	repoPushQueueAttemptsHeader,
	repoPushQueueDepthHeader,
	repoPushQueueOutcomeHeader,
	repoPushQueuePathHeader,
	repoPushQueuePositionHeader,
	repoPushQueueSourceIdHeader,
	repoPushQueueUpstreamHeader,
	repoPushQueueV1Path,
	repoPushQueueWaitMsHeader,
	repoPushQueueWallMsHeader,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'
import {
	createDurableObjectPushQueueStore,
	RepoPushQueueV1,
	routeToRepoPushQueue,
} from './index.ts'
import {
	parseReceivePackCommands,
	encodeGitFlushPktBytes,
	encodeGitPktLineBytes,
} from './repo-push-queue-commands.ts'
import { RepoPushQueue, type RepoPushQueueStore } from './repo-push-queue.ts'

const sourceId = '57a9ce42-dfc2-4867-bc01-2c0d05f23f07'
const upstream =
	'https://acct.artifacts.cloudflare.net/git/default/repo.git/git-receive-pack'
const busyBody = '{"error":"artifacts_git_receive_pack_busy"}'
const oidA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const oidB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const oidC = 'cccccccccccccccccccccccccccccccccccccccc'
const oidD = 'dddddddddddddddddddddddddddddddddddddddd'

function concatBytes(...parts: Array<Uint8Array>) {
	const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
	const out = new Uint8Array(total)
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.byteLength
	}
	return out
}

function receivePackRequestBody(
	commands: Array<{ oldOid: string; newOid: string; ref: string }>,
	capabilities = 'report-status side-band-64k',
	packMarker = 'PACK',
) {
	const packets: Array<Uint8Array> = []
	commands.forEach((command, index) => {
		const base = `${command.oldOid} ${command.newOid} ${command.ref}`
		const payload = index === 0 ? `${base}\0${capabilities}\n` : `${base}\n`
		packets.push(encodeGitPktLineBytes(payload))
	})
	packets.push(encodeGitFlushPktBytes())
	packets.push(new TextEncoder().encode(packMarker))
	return concatBytes(...packets)
}

function reportStatusOk(refs: Array<string>) {
	return concatBytes(
		encodeGitPktLineBytes('unpack ok\n'),
		...refs.map((ref) => encodeGitPktLineBytes(`ok ${ref}\n`)),
		encodeGitFlushPktBytes(),
	)
}

function createMemoryStore() {
	const chunks = new Map<string, Uint8Array>()
	const state = { fenced: false, puts: 0, maxChunkBytes: 0 }
	const assertLive = () => {
		if (state.fenced) throw new Error('Durable Object storage fenced')
	}
	const store: RepoPushQueueStore = {
		async putChunk(entryId, index, bytes) {
			assertLive()
			state.puts += 1
			state.maxChunkBytes = Math.max(state.maxChunkBytes, bytes.byteLength)
			chunks.set(`${entryId}:${index}`, bytes.slice())
		},
		async getChunk(entryId, index) {
			assertLive()
			return chunks.get(`${entryId}:${index}`)
		},
		async deleteEntry(entryId, chunkCount) {
			assertLive()
			for (let index = 0; index < chunkCount; index += 1) {
				chunks.delete(`${entryId}:${index}`)
			}
		},
		async sync() {
			assertLive()
		},
	}
	return { store, chunks, state }
}

function deferred<T = void>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((r) => {
		resolve = r
	})
	return { promise, resolve }
}

function pushRequest(
	body: BodyInit | ReadableStream<Uint8Array> | null,
	headers: Record<string, string> = {},
) {
	return new Request(`https://push-queue.internal${repoPushQueueV1Path}`, {
		method: 'POST',
		headers: {
			Authorization: 'Bearer art_v1_token',
			'Content-Type': 'application/x-git-receive-pack-request',
			[repoPushQueueSourceIdHeader]: sourceId,
			[repoPushQueueUpstreamHeader]: upstream,
			...headers,
		},
		body,
		duplex: 'half',
	} as RequestInit)
}

function manualStream() {
	let controller!: ReadableStreamDefaultController<Uint8Array>
	const stream = new ReadableStream<Uint8Array>({
		start(c) {
			controller = c
		},
	})
	return { stream, controller }
}

async function settle() {
	for (let i = 0; i < 20; i += 1) await Promise.resolve()
	await new Promise((resolve) => setTimeout(resolve, 0))
}

test('pushes from separate isolates share one FIFO and reach Artifacts one at a time', async () => {
	const { store } = createMemoryStore()
	const sent: Array<string> = []
	let inFlight = 0
	let maxInFlight = 0
	const gates: Array<ReturnType<typeof deferred<void>>> = []
	const queue = new RepoPushQueue({
		store,
		fetch: async (_url, init) => {
			inFlight += 1
			maxInFlight = Math.max(maxInFlight, inFlight)
			const text = await new Response(init.body).text()
			sent.push(text)
			const gate = deferred()
			gates.push(gate)
			await gate.promise
			inFlight -= 1
			return new Response(`ok ${text}`, { status: 200 })
		},
	})
	// Every origin isolate resolves the same Durable Object by source id.
	const namespace = {
		idFromName: (name: string) => name,
		get: () => ({ fetch: (request: Request) => queue.handle(request) }),
	} as unknown as DurableObjectNamespace

	const isolateA = routeToRepoPushQueue(pushRequest('push-1'), namespace)
	await settle()
	const isolateB = routeToRepoPushQueue(pushRequest('push-2'), namespace)
	await settle()
	const isolateC = routeToRepoPushQueue(pushRequest('push-3'), namespace)
	await settle()

	expect(sent).toEqual(['push-1'])
	gates[0]!.resolve()
	await settle()
	expect(sent).toEqual(['push-1', 'push-2'])
	gates[1]!.resolve()
	await settle()
	gates[2]!.resolve()

	const responses = await Promise.all([isolateA, isolateB, isolateC])
	expect(sent).toEqual(['push-1', 'push-2', 'push-3'])
	expect(maxInFlight).toBe(1)
	expect(await Promise.all(responses.map((r) => r.text()))).toEqual([
		'ok push-1',
		'ok push-2',
		'ok push-3',
	])
	expect(
		responses.map((r) => r.headers.get(repoPushQueuePositionHeader)),
	).toEqual(['0', '1', '2'])
	for (const response of responses) {
		expect(response.headers.get(repoPushQueuePathHeader)).toBe('v1')
		expect(response.headers.get(repoPushQueueAttemptsHeader)).toBe('1')
		expect(
			Number(response.headers.get(repoPushQueueWaitMsHeader)),
		).toBeGreaterThanOrEqual(0)
	}
})

test('every accepted response reports queue depth on arrival and Durable Object wall time', async () => {
	const { store } = createMemoryStore()
	let clock = 1_000
	const gates: Array<ReturnType<typeof deferred<void>>> = []
	const queue = new RepoPushQueue({
		store,
		now: () => clock,
		limits: { maxEntries: 2 },
		fetch: async (_url, init) => {
			await new Response(init.body).text()
			const gate = deferred()
			gates.push(gate)
			await gate.promise
			return new Response('ok', { status: 200 })
		},
	})

	const first = queue.handle(pushRequest('push-1'))
	await settle()
	clock += 100
	const second = queue.handle(pushRequest('push-2'))
	await settle()
	clock += 50
	const full = await queue.handle(pushRequest('push-3'))
	expect(full.status).toBe(503)
	expect(full.headers.get(repoPushQueueOutcomeHeader)).toBe('full')
	expect(full.headers.get(repoPushQueueDepthHeader)).toBe('2')
	expect(full.headers.get(repoPushQueueWallMsHeader)).toBe('0')

	clock += 1_000
	gates[0]!.resolve()
	await settle()
	clock += 500
	gates[1]!.resolve()
	const [firstResponse, secondResponse] = await Promise.all([first, second])
	expect(firstResponse.headers.get(repoPushQueueDepthHeader)).toBe('0')
	expect(firstResponse.headers.get(repoPushQueueWallMsHeader)).toBe('1150')
	expect(secondResponse.headers.get(repoPushQueueDepthHeader)).toBe('1')
	expect(secondResponse.headers.get(repoPushQueueWallMsHeader)).toBe('1550')

	const invalid = await queue.handle(
		pushRequest('x', { [repoPushQueueUpstreamHeader]: 'https://evil.test/x' }),
	)
	expect(invalid.status).toBe(400)
	expect(invalid.headers.get(repoPushQueueDepthHeader)).toBeNull()
})

test('a push joins the queue only after its pack has fully landed', async () => {
	const { store, chunks } = createMemoryStore()
	const sent: Array<string> = []
	const queue = new RepoPushQueue({
		store,
		fetch: async (_url, init) => {
			sent.push(await new Response(init.body).text())
			return new Response('ok', { status: 200 })
		},
	})
	const slow = manualStream()
	const slowPush = queue.handle(pushRequest(slow.stream))
	slow.controller.enqueue(new TextEncoder().encode('slow-'))
	await settle()
	expect(chunks.size).toBe(0)

	const fast = await queue.handle(pushRequest('fast'))
	expect(fast.status).toBe(200)
	expect(sent).toEqual(['fast'])

	slow.controller.enqueue(new TextEncoder().encode('upload'))
	slow.controller.close()
	expect((await slowPush).status).toBe(200)
	expect(sent).toEqual(['fast', 'slow-upload'])
	expect(chunks.size).toBe(0)
})

test('a landed push keeps its spot when the caller goes away', async () => {
	const { store } = createMemoryStore()
	const sent: Array<string> = []
	const first = deferred()
	const queue = new RepoPushQueue({
		store,
		fetch: async (_url, init) => {
			const text = await new Response(init.body).text()
			sent.push(text)
			if (text === 'first') await first.promise
			return new Response('ok', { status: 200 })
		},
	})
	const firstPush = queue.handle(pushRequest('first'))
	await settle()
	// Origin isolate dies after the handoff: nobody awaits this response.
	void queue.handle(pushRequest('abandoned'))
	await settle()
	first.resolve()
	await firstPush
	await settle()
	expect(sent).toEqual(['first', 'abandoned'])
	expect(queue.depth).toBe(0)
})

test('a handoff that dies before landing is never enqueued and leaves no chunks', async () => {
	const { store, chunks } = createMemoryStore()
	const sent: Array<string> = []
	const queue = new RepoPushQueue({
		store,
		limits: { chunkBytes: 4 },
		fetch: async () => {
			sent.push('sent')
			return new Response('ok')
		},
	})
	const broken = manualStream()
	const pending = queue.handle(pushRequest(broken.stream))
	broken.controller.enqueue(new TextEncoder().encode('partial-pack'))
	await settle()
	broken.controller.error(new Error('client disconnected'))
	const response = await pending
	expect(response.status).toBe(503)
	expect(response.headers.get('Retry-After')).toBe('2')
	expect(sent).toEqual([])
	expect(chunks.size).toBe(0)
	expect(queue.depth).toBe(0)
})

test('busy Artifacts is retried inside the queue and never surfaces raw', async () => {
	const { store } = createMemoryStore()
	let clock = 0
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		now: () => clock,
		sleep: async (ms) => {
			clock += ms
		},
		random: () => 0.5,
		fetch: async () => {
			calls += 1
			if (calls < 3) return new Response(busyBody, { status: 409 })
			return new Response('0000unpack ok\n', { status: 200 })
		},
	})
	const response = await queue.handle(pushRequest('pack'))
	expect(response.status).toBe(200)
	expect(await response.text()).toBe('0000unpack ok\n')
	expect(response.headers.get(repoPushQueueAttemptsHeader)).toBe('3')
})

test('in-band HTTP 200 busy (sideband fatal pkt-line) is retried inside the queue', async () => {
	const { store } = createMemoryStore()
	let clock = 0
	let calls = 0
	const inBandBusy = '0025\x03artifacts_git_receive_pack_busy\n'
	const queue = new RepoPushQueue({
		store,
		now: () => clock,
		sleep: async (ms) => {
			clock += ms
		},
		random: () => 0.5,
		fetch: async () => {
			calls += 1
			if (calls < 4) {
				return new Response(inBandBusy, {
					status: 200,
					headers: { 'Content-Type': 'application/x-git-receive-pack-result' },
				})
			}
			return new Response('000eunpack ok\n0000', { status: 200 })
		},
	})
	const response = await queue.handle(pushRequest('pack'))
	expect(response.status).toBe(200)
	const text = await response.text()
	expect(text).toBe('000eunpack ok\n0000')
	expect(response.headers.get(repoPushQueueAttemptsHeader)).toBe('4')
})

test('non-fast-forward and other upstream rejections pass through unchanged', async () => {
	const { store } = createMemoryStore()
	const reportStatus = '0000ng refs/heads/main non-fast-forward\n'
	const queue = new RepoPushQueue({
		store,
		fetch: async () =>
			new Response(reportStatus, {
				status: 200,
				headers: {
					'Content-Type': 'application/x-git-receive-pack-result',
				},
			}),
	})
	const response = await queue.handle(pushRequest('pack'))
	expect(response.status).toBe(200)
	expect(await response.text()).toBe(reportStatus)
	expect(response.headers.get('Content-Type')).toBe(
		'application/x-git-receive-pack-result',
	)

	const denied = new RepoPushQueue({
		store,
		fetch: async () => new Response('forbidden', { status: 403 }),
	})
	const deniedResponse = await denied.handle(pushRequest('pack'))
	expect(deniedResponse.status).toBe(403)
	expect(await deniedResponse.text()).toBe('forbidden')
})

test('permanent upstream 4xx responses are sent once', async () => {
	for (const status of [400, 403, 404, 422]) {
		const { store } = createMemoryStore()
		let sends = 0
		const queue = new RepoPushQueue({
			store,
			fetch: async () => {
				sends += 1
				return new Response('rejected', { status })
			},
		})

		const response = await queue.handle(pushRequest('pack'))

		expect(response.status).toBe(status)
		expect(sends).toBe(1)
	}
})

test('the 90s budget returns a clean 503 and is checked before every send', async () => {
	const { store, chunks } = createMemoryStore()
	let clock = 0
	const sends: Array<string> = []
	const queue = new RepoPushQueue({
		store,
		now: () => clock,
		sleep: async (ms) => {
			clock += ms
		},
		random: () => 0.999,
		fetch: async (_url, init) => {
			sends.push(await new Response(init.body).text())
			// Another writer holds the Artifacts lock the whole time.
			return new Response(busyBody, { status: 409 })
		},
	})
	const first = queue.handle(pushRequest('first'))
	const second = queue.handle(pushRequest('second'))
	const [firstResponse, secondResponse] = await Promise.all([first, second])

	expect(clock).toBeGreaterThanOrEqual(90_000)
	for (const response of [firstResponse, secondResponse]) {
		expect(response.status).toBe(503)
		expect(response.headers.get('Retry-After')).toBe('2')
		expect(response.headers.get(repoPushQueueOutcomeHeader)).toBe('timeout')
		expect(await response.text()).toBe('repository busy, retry')
	}
	// The second push's turn arrived after its deadline: no send at all.
	expect(sends.every((body) => body === 'first')).toBe(true)
	expect(secondResponse.headers.get(repoPushQueueAttemptsHeader)).toBe('0')
	expect(
		Number(secondResponse.headers.get(repoPushQueueWaitMsHeader)),
	).toBeGreaterThanOrEqual(90_000)
	expect(chunks.size).toBe(0)
})

test('drain: the in-flight push finishes after a new version fences storage; queued and new pushes get a retryable 503', async () => {
	const { store, state } = createMemoryStore()
	const inFlight = deferred()
	const sent: Array<string> = []
	const queue = new RepoPushQueue({
		store,
		fetch: async (_url, init) => {
			const text = await new Response(init.body).text()
			sent.push(text)
			if (text === 'in-flight') await inFlight.promise
			return new Response(`ok ${text}`, { status: 200 })
		},
	})
	const running = queue.handle(pushRequest('in-flight'))
	await settle()
	const queued = queue.handle(pushRequest('queued'))
	await settle()

	// New version takes over: this instance loses storage access.
	state.fenced = true
	const late = await queue.handle(pushRequest('late'))
	expect(late.status).toBe(503)
	expect(late.headers.get(repoPushQueueOutcomeHeader)).toBe('unavailable')

	inFlight.resolve()
	const runningResponse = await running
	expect(runningResponse.status).toBe(200)
	expect(await runningResponse.text()).toBe('ok in-flight')

	const queuedResponse = await queued
	expect(queuedResponse.status).toBe(503)
	expect(queuedResponse.headers.get('Retry-After')).toBe('2')
	expect(sent).toEqual(['in-flight'])
})

test('a new Durable Object instance clears leftovers from a replaced instance', async () => {
	const stored = new Map<string, unknown>([
		['chunk:old:000000', new Uint8Array(1)],
	])
	const blocked: Array<Promise<unknown>> = []
	const storage = {
		deleteAll: async () => stored.clear(),
	} as unknown as DurableObjectStorage
	const ctx = {
		storage,
		blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
			const promise = fn()
			blocked.push(promise)
			return promise
		},
	} as unknown as DurableObjectState
	new RepoPushQueueV1(ctx, {} as never)
	await Promise.all(blocked)
	expect(stored.size).toBe(0)
})

test('packs are chunked under the per-value storage cap and deleted after the push', async () => {
	const { store, chunks, state } = createMemoryStore()
	let received = 0
	const queue = new RepoPushQueue({
		store,
		limits: { chunkBytes: 1024, inMemorySendBytes: 0 },
		fetch: async (_url, init) => {
			received = (await new Response(init.body).arrayBuffer()).byteLength
			return new Response('ok')
		},
	})
	const pack = new Uint8Array(2_560).fill(7)
	const response = await queue.handle(pushRequest(pack))
	expect(response.status).toBe(200)
	expect(received).toBe(2_560)
	expect(state.puts).toBe(3)
	expect(state.maxChunkBytes).toBeLessThanOrEqual(1024)
	expect(chunks.size).toBe(0)
})

test('a 64 MiB push streams from storage and an extra byte is refused before sending', async () => {
	const block = new Uint8Array(1024 * 1024)
	const push = (extra: number) =>
		pushRequest(
			new ReadableStream<Uint8Array>({
				start(controller) {
					for (let i = 0; i < 64; i++) controller.enqueue(block)
					if (extra) controller.enqueue(new Uint8Array(extra))
					controller.close()
				},
			}),
		)
	let stored = 0
	let reads = 0
	let received = 0
	const queue = new RepoPushQueue({
		store: {
			async putChunk(_id, _index, bytes) {
				stored += bytes.byteLength
			},
			async getChunk() {
				reads++
				return block
			},
			async sync() {},
			async deleteEntry() {
				stored = 0
			},
		},
		fetch: async (_url, init) => {
			expect(stored).toBe(64 * 1024 * 1024)
			// Only the command prefix may have been read ahead of the fetch.
			expect(reads).toBeLessThan(4)
			const reader = new Response(init.body).body!.getReader()
			for (;;) {
				const { value, done } = await reader.read()
				if (done) break
				received += value.byteLength
			}
			return new Response('ok')
		},
	})
	expect((await queue.handle(push(0))).status).toBe(200)
	expect(stored).toBe(0)
	expect((await queue.handle(push(1))).status).toBe(413)
	expect(stored).toBe(0)
	expect(received).toBe(64 * 1024 * 1024)
})

test('oversized packs get 413 and a full queue gets a retryable 503', async () => {
	const { store, chunks } = createMemoryStore()
	const queue = new RepoPushQueue({
		store,
		limits: { bodyLimitBytes: 8, chunkBytes: 4, maxEntries: 1 },
		fetch: async () => new Response('ok'),
	})
	const tooLarge = await queue.handle(pushRequest('0123456789'))
	expect(tooLarge.status).toBe(413)
	expect(chunks.size).toBe(0)

	const hold = manualStream()
	const holding = queue.handle(pushRequest(hold.stream))
	await settle()
	const full = await queue.handle(pushRequest('next'))
	expect(full.status).toBe(503)
	expect(full.headers.get(repoPushQueueOutcomeHeader)).toBe('full')
	hold.controller.close()
	expect((await holding).status).toBe(200)
})

test('Artifacts sends never follow redirects and busy attempts are aborted before retry', async () => {
	const { store } = createMemoryStore()
	const inits: Array<RequestInit> = []
	const queue = new RepoPushQueue({
		store,
		sleep: async () => {},
		fetch: async (_url, init) => {
			inits.push(init)
			return inits.length === 1
				? new Response('0025\x03artifacts_git_receive_pack_busy\n')
				: new Response('000eunpack ok\n0000')
		},
	})
	const response = await queue.handle(pushRequest('pack'))
	expect(response.status).toBe(200)
	expect(inits.map((init) => init.redirect)).toEqual(['manual', 'manual'])
	expect(inits.map((init) => init.signal?.aborted)).toEqual([true, false])
})

test('the token is only forwarded to the Artifacts host', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			return new Response('ok')
		},
	})
	for (const foreign of [
		'https://evil.example/git/repo.git/git-receive-pack',
		'https://artifacts.cloudflare.net.evil.example/x/git-receive-pack',
		'http://acct.artifacts.cloudflare.net/git/repo.git/git-receive-pack',
		'https://user:pw@acct.artifacts.cloudflare.net/git/repo.git/git-receive-pack',
	]) {
		const response = await queue.handle(
			pushRequest('pack', { [repoPushQueueUpstreamHeader]: foreign }),
		)
		expect(response.status).toBe(400)
	}
	expect(calls).toBe(0)
	expect((await queue.handle(pushRequest('pack'))).status).toBe(200)
	expect(calls).toBe(1)
})

test('a stalled report-status body is aborted and the queue moves on', async () => {
	const { store, chunks } = createMemoryStore()
	let clock = 0
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		now: () => clock,
		limits: { budgetMs: 1_000, responseGraceMs: 0 },
		fetch: async (_url, init) => {
			calls += 1
			if (calls > 1) return new Response('000eunpack ok\n0000')
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					init.signal?.addEventListener('abort', () =>
						controller.error(new DOMException('aborted', 'AbortError')),
					)
				},
			})
			return new Response(body, { status: 200 })
		},
	})
	const stalled = queue.handle(pushRequest('first'))
	// The first push's deadline is 10ms away when it is sent; the second
	// arrives with a fresh budget.
	clock = 990
	const next = queue.handle(pushRequest('second'))
	const stalledResponse = await stalled
	expect(stalledResponse.status).toBe(503)
	expect(stalledResponse.headers.get(repoPushQueueOutcomeHeader)).toBe(
		'unavailable',
	)
	expect(stalledResponse.headers.get(repoPushQueueAttemptsHeader)).toBe('1')
	const nextResponse = await next
	expect(nextResponse.status).toBe(200)
	expect(await nextResponse.text()).toBe('000eunpack ok\n0000')
	expect(calls).toBe(2)
	await settle()
	expect(queue.depth).toBe(0)
	expect(chunks.size).toBe(0)
})

test('a rejected landing releases only the bytes it reserved', async () => {
	const { store } = createMemoryStore()
	const queue = new RepoPushQueue({
		store,
		limits: { bodyLimitBytes: 10, maxQueuedBytes: 8, chunkBytes: 64 },
		fetch: async () => new Response('ok'),
	})
	const holder = manualStream()
	const holding = queue.handle(pushRequest(holder.stream))
	holder.controller.enqueue(new TextEncoder().encode('123456'))
	await settle()

	const oversized = await queue.handle(pushRequest('0123456789AB'))
	expect(oversized.status).toBe(413)

	// The holder still reserves 6 of 8 bytes, so another 6 must not fit.
	const overCap = await queue.handle(pushRequest('abcdef'))
	expect(overCap.status).toBe(503)
	expect(overCap.headers.get(repoPushQueueOutcomeHeader)).toBe('full')

	holder.controller.close()
	expect((await holding).status).toBe(200)
	expect((await queue.handle(pushRequest('abcdef'))).status).toBe(200)
})

test('a landing that times out mid-write waits for the write before cleanup', async () => {
	const memory = createMemoryStore()
	const gate = deferred()
	const store: RepoPushQueueStore = {
		...memory.store,
		async putChunk(entryId, index, bytes) {
			await gate.promise
			await memory.store.putChunk(entryId, index, bytes)
		},
	}
	const queue = new RepoPushQueue({
		store,
		limits: { budgetMs: 5, chunkBytes: 4 },
		fetch: async () => new Response('ok'),
	})
	const landing = queue.handle(pushRequest('abcd'))
	await new Promise((resolve) => setTimeout(resolve, 30))
	gate.resolve()
	const response = await landing
	expect(response.status).toBe(408)
	await settle()
	expect(memory.chunks.size).toBe(0)
})

test('gateway rejects malformed handoffs and maps a dead Durable Object to a retryable 503', async () => {
	consoleError.mockImplementation(() => {})
	const throwing = {
		idFromName: (name: string) => name,
		get: () => ({
			fetch: async () => {
				throw new Error('Durable Object reset because its code was updated.')
			},
		}),
	} as unknown as DurableObjectNamespace
	const badSource = await routeToRepoPushQueue(
		pushRequest('x', { [repoPushQueueSourceIdHeader]: 'nope' }),
		throwing,
	)
	expect(badSource.status).toBe(400)
	const dead = await routeToRepoPushQueue(pushRequest('x'), throwing)
	expect(dead.status).toBe(503)
	expect(dead.headers.get('Retry-After')).toBe('2')
	expect(dead.headers.get(repoPushQueueOutcomeHeader)).toBe('unavailable')
	expect(String(consoleError.mock.calls[0]?.[0])).toContain(
		'repo-push-queue-stub-failed',
	)
})

test('stale old-sha is rejected locally with report-status and never reaches Artifacts', async () => {
	const { store } = createMemoryStore()
	const events: Array<string> = []
	let calls = 0
	const entered = deferred()
	const release = deferred()
	const queue = new RepoPushQueue({
		store,
		log: (event) => events.push(event.event),
		fetch: async () => {
			calls += 1
			entered.resolve()
			await release.promise
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
				headers: {
					'Content-Type': 'application/x-git-receive-pack-result',
				},
			})
		},
	})
	const pending = queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	await entered.promise
	const other = queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidC, ref: 'refs/heads/main' },
			]),
		),
	)
	release.resolve()
	expect((await pending).status).toBe(200)
	const stale = await other
	expect(stale.status).toBe(200)
	expect(calls).toBe(1)
	expect(stale.headers.get('Content-Type')).toBe(
		'application/x-git-receive-pack-result',
	)
	expect(stale.headers.get(repoPushQueueAttemptsHeader)).toBe('0')
	const staleBody = await stale.text()
	expect(staleBody).toContain('unpack ok\n')
	expect(staleBody).toContain('ng refs/heads/main fetch first\n')
	expect(events).toContain('stale')
})

test('fresh push after a landed tip is still sent to Artifacts', async () => {
	const { store } = createMemoryStore()
	const sent: Array<string> = []
	const queue = new RepoPushQueue({
		store,
		fetch: async (_url, init) => {
			sent.push(await new Response(init.body).text())
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
			})
		},
	})
	await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	const fresh = await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidB, newOid: oidC, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(fresh.status).toBe(200)
	expect(sent).toHaveLength(2)
	expect(sent[1]).toContain(`${oidB} ${oidC} refs/heads/main`)
})

test('mixed multi-ref: all known-stale rejects locally; any cache-miss falls through', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const entered = deferred()
	const release = deferred()
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			entered.resolve()
			await release.promise
			return new Response(
				reportStatusOk(['refs/heads/main', 'refs/heads/feature']),
				{ status: 200 },
			)
		},
	})
	const pending = queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/feature' },
			]),
		),
	)
	await entered.promise
	const other = queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidC, ref: 'refs/heads/main' },
				{ oldOid: oidA, newOid: oidC, ref: 'refs/heads/feature' },
			]),
		),
	)
	const mixedPending = queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidC, ref: 'refs/heads/main' },
				{ oldOid: oidA, newOid: oidC, ref: 'refs/heads/other' },
			]),
		),
	)
	release.resolve()
	expect((await pending).status).toBe(200)
	const bothStale = await other
	expect(calls).toBe(1)
	const bothStaleBody = await bothStale.text()
	expect(bothStaleBody).toContain('ng refs/heads/main fetch first\n')
	expect(bothStaleBody).toContain('ng refs/heads/feature fetch first\n')

	const mixed = await mixedPending
	expect(mixed.status).toBe(200)
	expect(calls).toBe(2)
})

test('known-stale without report-status falls through instead of synthesizing status', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const entered = deferred()
	const release = deferred()
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			entered.resolve()
			await release.promise
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
			})
		},
	})
	const pending = queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	await entered.promise
	const other = queue.handle(
		pushRequest(
			receivePackRequestBody(
				[{ oldOid: oidA, newOid: oidC, ref: 'refs/heads/main' }],
				'side-band-64k',
			),
		),
	)
	release.resolve()
	expect((await pending).status).toBe(200)
	const noStatus = await other
	expect(noStatus.status).toBe(200)
	expect(calls).toBe(2)
})

test('a no-op land does not wedge later pushes from that tip', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
			})
		},
	})
	await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidA, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(calls).toBe(1)
	const next = await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(next.status).toBe(200)
	expect(calls).toBe(2)
})

test('a force-push rewind to a historical tip falls through to Artifacts', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
			})
		},
	})
	await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidB, newOid: oidC, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(calls).toBe(2)
	// Outside force-push reset main back to oidA; client fetched and pushes on.
	const rewind = await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidD, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(rewind.status).toBe(200)
	expect(calls).toBe(3)
})

test('an outside-writer tip does not wedge the cache after the client fetches', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			if (calls === 1) {
				return new Response(reportStatusOk(['refs/heads/main']), {
					status: 200,
				})
			}
			// Second send is the client that already fetched the outside tip.
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
			})
		},
	})
	await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(calls).toBe(1)
	// Outside writer moved main to oidC. Client fetched oidC and pushes onward.
	const afterOutside = await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidC, newOid: oidD, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(afterOutside.status).toBe(200)
	expect(calls).toBe(2)
})

test('Artifacts ng clears the landed tip so a later fetch-based push can send', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			if (calls === 1) {
				return new Response(reportStatusOk(['refs/heads/main']), {
					status: 200,
				})
			}
			if (calls === 2) {
				return new Response(
					concatBytes(
						encodeGitPktLineBytes('unpack ok\n'),
						encodeGitPktLineBytes('ng refs/heads/main non-fast-forward\n'),
						encodeGitFlushPktBytes(),
					),
					{ status: 200 },
				)
			}
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
			})
		},
	})
	await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	// Cache tip is oidB; client still thinks tip is oidB but Artifacts moved.
	const rejected = await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidB, newOid: oidC, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(rejected.status).toBe(200)
	expect(await rejected.text()).toContain('ng refs/heads/main non-fast-forward')
	expect(calls).toBe(2)
	// After ng cleared the cache, a push based on the real tip falls through.
	const recovered = await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidD, newOid: oidA, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(recovered.status).toBe(200)
	expect(calls).toBe(3)
})

test('unknown or unparseable command section falls through to a normal Artifacts send', async () => {
	const { store } = createMemoryStore()
	let calls = 0
	const queue = new RepoPushQueue({
		store,
		fetch: async () => {
			calls += 1
			return new Response(reportStatusOk(['refs/heads/main']), {
				status: 200,
			})
		},
	})
	await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidB, ref: 'refs/heads/main' },
			]),
		),
	)
	expect(calls).toBe(1)

	const uncachedRef = await queue.handle(
		pushRequest(
			receivePackRequestBody([
				{ oldOid: oidA, newOid: oidC, ref: 'refs/heads/topic' },
			]),
		),
	)
	expect(uncachedRef.status).toBe(200)
	expect(calls).toBe(2)

	const opaque = await queue.handle(pushRequest('not-a-receive-pack-body'))
	expect(opaque.status).toBe(200)
	expect(calls).toBe(3)
})

test('Durable Object store chunks keys and deletes in batches', async () => {
	const stored = new Map<string, unknown>()
	const deleteCalls: Array<number> = []
	const storage = {
		put: async (key: string, value: unknown) => {
			stored.set(key, value)
		},
		get: async (key: string) => stored.get(key),
		delete: async (keys: Array<string>) => {
			deleteCalls.push(keys.length)
			for (const key of keys) stored.delete(key)
			return keys.length
		},
		sync: async () => {},
	} as unknown as DurableObjectStorage
	const store = createDurableObjectPushQueueStore(storage)
	for (let index = 0; index < 130; index += 1) {
		await store.putChunk('entry', index, new Uint8Array([index % 255]))
	}
	expect((await store.getChunk('entry', 129))?.[0]).toBe(129)
	await store.deleteEntry('entry', 130)
	expect(stored.size).toBe(0)
	expect(deleteCalls).toEqual([128, 2])
})

test.each(['missing', 'lost', 'truncated', 'error', 'sideband', 'outside'])(
	'a %s report or outside rewind cannot strand later pushes',
	async (mode) => {
		const { store } = createMemoryStore()
		const ref = 'refs/heads/main'
		let tip = oidA
		let calls = 0
		const queue = new RepoPushQueue({
			store,
			now: () => 1,
			fetch: async (_url, init) => {
				const command = parseReceivePackCommands(
					new Uint8Array(await new Response(init.body).arrayBuffer()),
				)?.commands[0]
				if (!command || command.oldOid !== tip)
					return new Response('unexpected old tip', { status: 409 })
				calls++
				tip = command.newOid
				const ok = reportStatusOk([ref])
				if (tip === oidA) {
					if (mode === 'lost') throw new Error('report lost')
					if (mode === 'missing') return new Response('')
					if (mode === 'error') return new Response('retry', { status: 502 })
					if (mode === 'truncated') return new Response(ok.slice(0, -4))
					if (mode === 'sideband')
						return new Response(
							concatBytes(
								encodeGitPktLineBytes(
									concatBytes(new Uint8Array([1]), ok.slice(0, 7)),
								),
								encodeGitPktLineBytes(
									concatBytes(new Uint8Array([1]), ok.slice(7)),
								),
								encodeGitFlushPktBytes(),
							),
						)
				}
				return new Response(ok)
			},
		})
		const push = (oldOid: string, newOid: string, capabilities?: string) =>
			queue.handle(
				pushRequest(
					receivePackRequestBody([{ oldOid, newOid, ref }], capabilities),
				),
			)
		expect((await push(oidA, oidB)).status).toBe(200)
		if (mode === 'outside') tip = oidA
		else {
			const reply = await push(
				oidB,
				oidA,
				mode === 'missing' ? 'side-band-64k' : undefined,
			)
			expect(reply.status).toBe(
				mode === 'lost' ? 503 : mode === 'error' ? 502 : 200,
			)
		}
		expect(tip).toBe(oidA)
		const retry = await push(oidA, oidC)
		expect(retry.headers.get(repoPushQueueAttemptsHeader)).toBe('1')
		expect(tip).toBe(oidC)
		expect((await push(oidC, oidD)).status).toBe(200)
		expect(tip).toBe(oidD)
		expect(calls).toBe(mode === 'outside' ? 3 : 4)
	},
)
