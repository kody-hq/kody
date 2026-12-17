#!/usr/bin/env node
/**
 * node tools/latency-bench/realtime.ts --mock [--cli kody] [--mode staggered]
 * node tools/latency-bench/realtime.ts --write-fixture ./bench-app
 * REALTIME_BENCH_COOKIE='name=value' node tools/latency-bench/realtime.ts --url wss://app.example/ws
 *
 * Change the generated fixture's package scope to your org before publishing
 * or creating a preview. Point --url at that app's /ws endpoint.
 * Use a fresh, authorized copy of the app's browser Cookie header, not a CLI
 * API token. The fixture requires a member visit and sends a readiness frame.
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const modes = ['synchronized', 'staggered', '5hz', 'burst'] as const
type Mode = (typeof modes)[number]
const sockets = 8
const rounds = 100
const warmupRounds = 10
const sentCount = sockets * rounds
const deliveryWindowMs = 300
const drainMs = 10_000
const readyFrame = 'realtime-bench-ready'
const NodeWebSocket = WebSocket as unknown as new (
	url: URL,
	options: { headers: Record<string, string> },
) => WebSocket

async function writeFixture(root: string) {
	await mkdir(root)
	await writeFile(
		join(root, 'package.json'),
		JSON.stringify(
			{
				name: '@bench/realtime-bench',
				version: '0.0.0',
				type: 'module',
				exports: { '.': './index.ts' },
				kody: {
					description: 'Realtime fanout latency benchmark',
					app: { entry: './app.ts' },
				},
			},
			null,
			2,
		) + '\n',
	)
	await writeFile(join(root, 'README.md'), '# Realtime latency benchmark\n')
	await writeFile(
		join(root, 'AGENTS.md'),
		'# Realtime latency benchmark fixture\n',
	)
	await writeFile(join(root, 'index.ts'), 'export default () => null\n')
	await writeFile(
		join(root, 'app.ts'),
		`
const topic = 'movement'

export default { fetch: () => new Response('Realtime latency benchmark') }

export function handleRealtimeEvent({ event, message, visitor }: {
	event: 'connect' | 'message' | 'disconnect'
	message?: { json?: { n?: number } | null } | null
	visitor: unknown
}) {
	if (event === 'connect' && visitor) {
		return [
			{ type: 'subscribe', topic },
			{ type: 'send', data: '${readyFrame}' },
		]
	}
	if (event === 'message' && Number.isInteger(message?.json?.n)) {
		return [{ type: 'broadcast', topic, data: message.json }]
	}
	return []
}
`.trimStart(),
	)
}

async function runMock(
	cli: string | undefined,
	run: (url: URL) => Promise<void>,
) {
	const scratch = await mkdtemp(join(tmpdir(), 'kody-realtime-bench-'))
	try {
		const app = join(scratch, 'app')
		const ready = join(scratch, 'ready.json')
		await writeFixture(app)
		const args = [
			'dev',
			'serve',
			'--target',
			'mock',
			'--port',
			'0',
			'--no-live-reload',
			'--ready-file',
			ready,
		]
		const child = spawn(
			cli ?? process.execPath,
			cli
				? args
				: [
						fileURLToPath(
							new URL('../../packages/cli/dist/bin.js', import.meta.url),
						),
						...args,
					],
			{
				cwd: app,
				env: { ...process.env, KODY_CACHE_DIR: join(scratch, 'cache') },
				stdio: ['ignore', 'inherit', 'inherit'],
			},
		)
		let stopped = false
		const exited = new Promise<string>((resolve) => {
			child.once('error', (error) => {
				stopped = true
				resolve(error.message)
			})
			child.once('exit', (code, signal) => {
				stopped = true
				resolve(String(code ?? signal))
			})
		})
		try {
			const deadline = performance.now() + 240_000
			while (performance.now() < deadline) {
				if (stopped) throw new Error(`Mock server stopped: ${await exited}`)
				const state = await readFile(ready, 'utf8').catch(
					(error: NodeJS.ErrnoException) => {
						if (error.code !== 'ENOENT') throw error
						return null
					},
				)
				if (state) {
					const { port, basePath } = JSON.parse(state) as {
						port: number
						basePath: string
					}
					return await run(new URL(`ws://127.0.0.1:${port}${basePath}/ws`))
				}
				await delay(200)
			}
			throw new Error('Mock server did not become ready in 240 seconds')
		} finally {
			if (!stopped) {
				child.kill('SIGTERM')
				const forceStop = setTimeout(() => child.kill('SIGKILL'), 5_000)
				try {
					await exited
				} finally {
					clearTimeout(forceStop)
				}
			}
		}
	} finally {
		await rm(scratch, { recursive: true, force: true })
	}
}

function formatStats(samples: Array<number>) {
	if (samples.length === 0) return 'p50=n/a p95=n/a p99=n/a max=n/a'
	const values = [...samples].sort((a, b) => a - b)
	const quantile = (p: number) =>
		values[Math.ceil(p * values.length) - 1]!.toFixed(2)
	return `p50=${quantile(0.5)} p95=${quantile(0.95)} p99=${quantile(0.99)} max=${quantile(1)}`
}

function openReceiver(
	url: URL,
	headers: Record<string, string>,
	sentAt: Array<number>,
	onDelivery: () => void,
) {
	const socket = new NodeWebSocket(url, { headers })
	const receivedAt = new Map<number, number>()
	let closeCode: number | undefined
	let duplicates = 0
	const ready = new Promise<void>((resolve, reject) => {
		const timeout = setTimeout(
			() =>
				reject(
					new Error('No member subscription ready frame within 15 seconds'),
				),
			15_000,
		)
		socket.addEventListener(
			'error',
			() => {
				clearTimeout(timeout)
				reject(
					new Error(
						'WebSocket connection failed; verify the URL and visit cookie',
					),
				)
			},
			{ once: true },
		)
		socket.addEventListener(
			'close',
			(event) => {
				closeCode = event.code
				clearTimeout(timeout)
				reject(new Error(`WebSocket closed with code ${event.code}`))
			},
			{ once: true },
		)
		socket.addEventListener('message', (event) => {
			const now = performance.now()
			if (event.data === readyFrame) {
				clearTimeout(timeout)
				resolve()
				return
			}
			if (typeof event.data !== 'string') return
			try {
				const data = JSON.parse(event.data) as { n?: number } | null
				const n = data?.n
				if (typeof n !== 'number' || sentAt[n] === undefined) return
				if (receivedAt.has(n)) {
					duplicates++
					return
				}
				receivedAt.set(n, now)
				onDelivery()
			} catch {
				// Non-benchmark frames are not deliveries.
			}
		})
	})
	return {
		socket,
		ready,
		receivedAt,
		get closeCode() {
			return closeCode
		},
		get duplicates() {
			return duplicates
		},
	}
}

async function benchmark(url: URL, mode: Mode, cookie?: string) {
	const origin = new URL(url.origin)
	origin.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
	const headers = { origin: origin.origin, ...(cookie && { cookie }) }
	const sentAt: Array<number> = []
	let resolveAllDelivered = () => {}
	const allDelivered = new Promise<void>((resolve) => {
		resolveAllDelivered = resolve
	})
	let remaining = sentCount * sockets
	const receivers = Array.from({ length: sockets }, () =>
		openReceiver(url, headers, sentAt, () => {
			if (--remaining === 0) resolveAllDelivered()
		}),
	)
	try {
		await Promise.all(receivers.map((receiver) => receiver.ready))
		const start = performance.now()
		const interval = mode === '5hz' ? 200 : 100
		const scheduleLag: Array<number> = []
		for (let n = 0; n < sentCount; n++) {
			const sender = n % sockets
			const scheduled =
				start +
				Math.floor(n / sockets) * interval +
				(mode === 'staggered' ? (sender * interval) / sockets : 0)
			if (mode !== 'burst' && (sender === 0 || mode === 'staggered')) {
				const wait = scheduled - performance.now()
				if (wait > 0) await delay(wait)
			}
			const frame = JSON.stringify({ n })
			const socket = receivers[sender]!.socket
			if (socket.readyState !== WebSocket.OPEN) {
				throw new Error(
					`Sender ${sender + 1} closed after ${n} of ${sentCount} sends`,
				)
			}
			const now = performance.now()
			sentAt.push(now)
			if (mode !== 'burst') scheduleLag.push(Math.max(0, now - scheduled))
			socket.send(frame)
		}
		const drain = new AbortController()
		try {
			await Promise.race([
				allDelivered,
				delay(drainMs, undefined, { signal: drain.signal }),
			])
		} finally {
			drain.abort()
		}
		const cutoff = sentAt[sentCount - 1]! + deliveryWindowMs
		const latencies: Array<number> = []
		console.log(
			`${mode}: ${sockets} sockets, ${rounds} rounds, ${warmupRounds} warmup, latency in ms`,
		)
		for (const [i, receiver] of receivers.entries()) {
			const samples: Array<number> = []
			let withinWindow = 0
			for (const [n, received] of receiver.receivedAt) {
				if (received <= cutoff) withinWindow++
				if (n >= warmupRounds * sockets) samples.push(received - sentAt[n]!)
			}
			latencies.push(...samples)
			console.log(
				`  receiver ${i + 1}: ${formatStats(samples)} by +300ms=${withinWindow}/${sentCount} total=${receiver.receivedAt.size}/${sentCount} duplicates=${receiver.duplicates}${receiver.closeCode === undefined ? '' : ` close=${receiver.closeCode}`}`,
			)
		}
		console.log(
			`  all deliveries: ${formatStats(latencies)} timed=${latencies.length}`,
		)
		if (scheduleLag.length)
			console.log(`  send schedule lag: ${formatStats(scheduleLag)}`)
		if (remaining) process.exitCode = 1
	} finally {
		for (const { socket } of receivers) socket.close()
	}
}

const { values } = parseArgs({
	options: {
		mock: { type: 'boolean' },
		cli: { type: 'string' },
		url: { type: 'string' },
		mode: { type: 'string' },
		'write-fixture': { type: 'string' },
	},
})
if (
	Number(Boolean(values.mock)) +
		Number(Boolean(values.url)) +
		Number(Boolean(values['write-fixture'])) !==
	1
) {
	throw new Error(
		'Choose one of --mock, --url <ws-url>, or --write-fixture <directory>',
	)
}
const selectedModes = modes.filter(
	(mode) => !values.mode || mode === values.mode,
)
if (selectedModes.length === 0) throw new Error(`Unknown mode: ${values.mode}`)
if (values['write-fixture']) {
	await writeFixture(values['write-fixture'])
} else if (values.mock) {
	await runMock(values.cli, async (url) => {
		for (const mode of selectedModes) await benchmark(url, mode)
	})
} else {
	const url = new URL(values.url!)
	if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
		throw new Error('--url must be a WebSocket URL')
	}
	const cookie = process.env.REALTIME_BENCH_COOKIE
	if (!cookie)
		throw new Error('Set REALTIME_BENCH_COOKIE to the app visit Cookie header')
	if (
		url.protocol === 'ws:' &&
		!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)
	) {
		throw new Error(
			'Use wss:// when sending a visit cookie to a non-loopback host',
		)
	}
	for (const mode of selectedModes) await benchmark(url, mode, cookie)
}
