/**
 * `kody dev serve --target mock` relays clean WebSocket closing handshakes for
 * both client-initiated and worker-initiated closes on default (`/ws`) and
 * named (`/ws/<facet>`) facets, with and without `--simulate-latency`.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
	mkdir,
	mkdtemp,
	realpath,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveDevAuth } from '../src/dev-command.js'
import { parseDevSimulation, type LocalKody } from '../src/dev/local-kody.js'
import type { PackageAppDevServer } from '../src/package-app-dev.js'
import { loadPackageManifest } from '../src/package-manifest.js'
import { startLocalKodyPackageAppDev } from './dev-server-harness.js'

const devRuntimeBuilt = existsSync(
	join(
		dirname(fileURLToPath(import.meta.url)),
		'../../dev-runtime/dist/index.js',
	),
)

async function writeTree(root: string, files: Record<string, string>) {
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, path)), { recursive: true })
		await writeFile(`${join(root, path)}.next`, content)
		await rename(`${join(root, path)}.next`, join(root, path))
	}
}

async function openSocket(url: string) {
	const ws = new WebSocket(url)
	const messages: Array<unknown> = []
	let resolveNext: (() => void) | null = null
	ws.addEventListener('message', (event) => {
		messages.push(JSON.parse(String(event.data)))
		resolveNext?.()
		resolveNext = null
	})
	const closePromise = new Promise<{
		code: number
		reason: string
		wasClean: boolean
		closedAt: number
	}>((resolve) => {
		ws.addEventListener('close', (event) => {
			resolve({
				code: event.code,
				reason: event.reason,
				wasClean: event.wasClean,
				closedAt: performance.now(),
			})
		})
	})
	await new Promise<void>((resolve, reject) => {
		ws.addEventListener('open', () => resolve(), { once: true })
		ws.addEventListener(
			'error',
			() => reject(new Error(`WebSocket failed to open for ${url}`)),
			{ once: true },
		)
	})
	const nextMessage = async (label: string) => {
		if (messages.length === 0) {
			await Promise.race([
				new Promise<void>((resolve) => {
					resolveNext = resolve
				}),
				new Promise<never>((_, reject) =>
					setTimeout(
						() => reject(new Error(`Timed out waiting for ${label}`)),
						5_000,
					),
				),
			])
		}
		return messages.shift()
	}
	return { ws, nextMessage, closePromise }
}

async function verifyWebSocketCloses(input: { simulateLatency: boolean }) {
	const scratch = await realpath(
		await mkdtemp(join(tmpdir(), 'kody-dev-ws-close-')),
	)
	const cache = await mkdtemp(join(tmpdir(), 'kody-dev-ws-close-cache-'))
	const previousCache = process.env.KODY_CACHE_DIR
	const previousStub = process.env.KODY_DEV_STUB_RUNTIME
	process.env.KODY_CACHE_DIR = cache
	delete process.env.KODY_DEV_STUB_RUNTIME
	const appRoot = join(scratch, 'app')
	await writeTree(appRoot, {
		'package.json': `${JSON.stringify(
			{
				name: '@local/ws-close-app',
				version: '0.0.0',
				type: 'module',
				exports: { '.': './src/index.ts' },
				kody: {
					description: 'WebSocket close handshake fixture',
					app: {
						entry: './src/app.ts',
					},
				},
			},
			null,
			2,
		)}\n`,
		'README.md': '# ws-close-app\n',
		'AGENTS.md': '# ws-close-app\n',
		'src/index.ts':
			"export default async function main() {\n\treturn 'ok'\n}\n",
		'src/app.ts': `export default {
	async fetch() {
		return new Response('ok')
	},
}

export function handleRealtimeEvent(payload: {
	event: 'connect' | 'message' | 'disconnect'
	facet: string
	message?: { json?: Record<string, unknown> | null }
}) {
	if (payload.event === 'connect') {
		return [{ type: 'send', data: { ready: true, facet: payload.facet } }]
	}
	if (payload.event === 'message') {
		const body = payload.message?.json ?? null
		if (body?.closeByWorker === true) {
			return [{ type: 'close', code: 1000, reason: 'worker-done' }]
		}
		return [{ type: 'send', data: { echo: body, facet: payload.facet } }]
	}
	return []
}
`,
	})
	execFileSync('git', ['init', '--quiet', appRoot])
	const manifest = await loadPackageManifest(appRoot)
	const auth = await resolveDevAuth({
		target: 'mock',
		token: 'mock',
		apiUrl: 'https://api.kody.codes',
		resetStorage: true,
		packageId: 'local:ws-close-app',
	})
	const simulation = input.simulateLatency
		? parseDevSimulation({ simulateLatency: true })
		: undefined
	let kody: LocalKody | undefined
	let server: PackageAppDevServer | undefined
	const openSockets: Array<WebSocket> = []
	try {
		const started = await startLocalKodyPackageAppDev({
			manifest,
			simulation,
			serverOptions: ({ localKody, port }) => ({
				manifest,
				localKody,
				token: auth.token,
				apiUrl: auth.apiUrl,
				target: 'mock',
				port,
				liveReload: false,
				debounceMs: 20,
			}),
		})
		kody = started.kody
		server = started.server
		const wsOrigin = server.localUrl.replace(/^http/, 'ws').replace(/\/$/, '')

		for (const { path, expectedFacet } of [
			{ path: '/ws', expectedFacet: 'main' },
			{ path: '/ws/watch-sample', expectedFacet: 'watch-sample' },
		]) {
			// Client-initiated close(1000, 'done') after ready + echo.
			const client = await openSocket(`${wsOrigin}${path}`)
			openSockets.push(client.ws)
			assert.deepEqual(await client.nextMessage(`ready ${path}`), {
				ready: true,
				facet: expectedFacet,
			})
			client.ws.send(JSON.stringify({ hello: expectedFacet }))
			assert.deepEqual(await client.nextMessage(`echo ${path}`), {
				echo: { hello: expectedFacet },
				facet: expectedFacet,
			})
			const clientCloseStarted = performance.now()
			client.ws.close(1000, 'done')
			const clientClose = await Promise.race([
				client.closePromise,
				new Promise<never>((_, reject) =>
					setTimeout(
						() => reject(new Error(`Client close timed out on ${path}`)),
						3_000,
					),
				),
			])
			const clientElapsedMs = clientClose.closedAt - clientCloseStarted
			assert.equal(clientClose.code, 1000, `${path} client close code`)
			assert.equal(clientClose.reason, 'done', `${path} client close reason`)
			assert.equal(clientClose.wasClean, true, `${path} client close wasClean`)
			assert.ok(
				clientElapsedMs < 2_000,
				`${path} client close took ${Math.round(clientElapsedMs)}ms`,
			)

			// Worker-initiated close with code 1000.
			const worker = await openSocket(`${wsOrigin}${path}`)
			openSockets.push(worker.ws)
			assert.deepEqual(await worker.nextMessage(`worker ready ${path}`), {
				ready: true,
				facet: expectedFacet,
			})
			const workerCloseStarted = performance.now()
			worker.ws.send(JSON.stringify({ closeByWorker: true }))
			const workerClose = await Promise.race([
				worker.closePromise,
				new Promise<never>((_, reject) =>
					setTimeout(
						() => reject(new Error(`Worker close timed out on ${path}`)),
						3_000,
					),
				),
			])
			const workerElapsedMs = workerClose.closedAt - workerCloseStarted
			assert.equal(workerClose.code, 1000, `${path} worker close code`)
			assert.equal(
				workerClose.reason,
				'worker-done',
				`${path} worker close reason`,
			)
			assert.equal(workerClose.wasClean, true, `${path} worker close wasClean`)
			assert.ok(
				workerElapsedMs < 2_000,
				`${path} worker close took ${Math.round(workerElapsedMs)}ms`,
			)
		}
	} finally {
		for (const ws of openSockets) {
			if (
				ws.readyState === WebSocket.OPEN ||
				ws.readyState === WebSocket.CONNECTING
			) {
				try {
					ws.close()
				} catch {
					// Best-effort cleanup so proxy shutdown does not stall on failure.
				}
			}
		}
		await Promise.allSettled([
			kody?.close(),
			server?.close(),
			auth.closeMock?.(),
		])
		if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
		else process.env.KODY_CACHE_DIR = previousCache
		if (previousStub === undefined) delete process.env.KODY_DEV_STUB_RUNTIME
		else process.env.KODY_DEV_STUB_RUNTIME = previousStub
		await Promise.allSettled([
			rm(scratch, { recursive: true, force: true, maxRetries: 10 }),
			rm(cache, { recursive: true, force: true, maxRetries: 10 }),
		])
	}
}

test(
	'kody dev serve --target mock relays clean WebSocket closes on default and named facets',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		await verifyWebSocketCloses({ simulateLatency: false })
	},
)

test(
	'kody dev serve --target mock --simulate-latency relays clean WebSocket closes on default and named facets',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		await verifyWebSocketCloses({ simulateLatency: true })
	},
)
