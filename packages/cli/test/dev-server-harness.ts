import { cp, realpath, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveDevAuth } from '../src/dev-command.js'
import type { DevEvent } from '../src/dev/dev-events.js'
import { defaultDevPort, reserveDevPort } from '../src/dev/dev-port.js'
import {
	createLocalKodyUpstream,
	startLocalKody,
	type LocalKody,
} from '../src/dev/local-kody.js'
import {
	startPackageAppDev,
	type PackageAppDevOptions,
	type PackageAppDevServer,
} from '../src/package-app-dev.js'
import {
	loadPackageManifest,
	type KodyPackageManifest,
} from '../src/package-manifest.js'
import { StructuredCliError } from '../src/structured-error.js'
import { ensureWorkerdBinary } from '../src/workerd-binary.js'

const fixtureRoot = join(
	dirname(fileURLToPath(import.meta.url)),
	'fixtures/sample-package',
)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const appEntry = `import { message } from './message.ts'

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    console.log('handling', url.pathname, { n: 1 })
    if (url.pathname === '/boom') throw new Error('kaboom')
    return new Response('<!doctype html><html><head></head><body>' + message + '</body></html>', {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  },
}
`

export async function withDevServer(
	run: (input: {
		server: PackageAppDevServer
		root: string
		events: Array<DevEvent>
		writeMessage: (source: string) => Promise<void>
	}) => Promise<void>,
	options: Partial<PackageAppDevOptions> & {
		/** Runs after the fixture is copied and before the manifest is loaded. */
		prepare?: (root: string) => Promise<void>
	} = {},
): Promise<void> {
	const { prepare, ...devOptions } = options
	const cleanups: Array<() => void | Promise<void>> = []
	let primaryError: unknown
	let hasPrimaryError = false
	const cleanupErrors: Array<unknown> = []
	try {
		// Resolve workerd from the real cache before KODY_CACHE_DIR is pointed at scratch.
		const workerdPath = devOptions.workerdPath ?? (await ensureWorkerdBinary())
		const rawRoot = await mkdtemp(join(tmpdir(), 'kody-dev-server-test-'))
		cleanups.push(() =>
			rm(rawRoot, { recursive: true, force: true, maxRetries: 10 }),
		)
		const root = await realpath(rawRoot)
		const cache = await mkdtemp(join(tmpdir(), 'kody-dev-server-cache-'))
		cleanups.push(() =>
			rm(cache, { recursive: true, force: true, maxRetries: 10 }),
		)
		const previousCache = process.env.KODY_CACHE_DIR
		cleanups.push(() => {
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
		})
		process.env.KODY_CACHE_DIR = cache
		await cp(fixtureRoot, root, { recursive: true })
		await writeFile(join(root, 'app/entry.ts'), appEntry)
		const messagePath = join(root, 'app/message.ts')
		// Replace via rename so every write is a new inode (editor / sed -i style).
		const writeMessage = async (source: string) => {
			await writeFile(`${messagePath}.next`, source)
			await rename(`${messagePath}.next`, messagePath)
		}
		await writeMessage(`export const message = 'v0'\n`)
		await prepare?.(root)
		const auth = await resolveDevAuth({
			target: 'mock',
			token: 'mock',
			apiUrl: 'https://api.kody.codes',
			resetStorage: true,
			packageId: 'local:sample-dev-package',
		})
		cleanups.push(async () => {
			await auth.closeMock?.()
		})
		const events: Array<DevEvent> = []
		const server = await startPackageAppDev({
			manifest: await loadPackageManifest(root),
			token: auth.token,
			apiUrl: auth.apiUrl,
			target: 'mock',
			debounceMs: 20,
			workerdPath,
			onEvent: (event) => events.push(event),
			...devOptions,
		})
		cleanups.push(() => server.close())
		await run({ server, root, events, writeMessage })
	} catch (error) {
		primaryError = error
		hasPrimaryError = true
	} finally {
		while (cleanups.length > 0) {
			const cleanup = cleanups.pop()
			if (!cleanup) continue
			try {
				await cleanup()
			} catch (error) {
				cleanupErrors.push(error)
			}
		}
	}
	if (hasPrimaryError) throw primaryError
	if (cleanupErrors.length > 0) {
		throw cleanupErrors.length === 1
			? cleanupErrors[0]
			: new AggregateError(
					cleanupErrors,
					'One or more dev server cleanup steps failed',
				)
	}
}

export async function startLocalKodyPackageAppDev(input: {
	manifest: KodyPackageManifest
	host?: string
	attempts?: number
	simulation?: Parameters<typeof startLocalKody>[0]['simulation']
	createUpstream?: (
		kody: LocalKody,
	) => ReturnType<typeof createLocalKodyUpstream>
	serverOptions: (context: {
		kody: LocalKody
		localKody: ReturnType<typeof createLocalKodyUpstream>
		port: number
	}) => PackageAppDevOptions
}): Promise<{
	port: number
	kody: LocalKody
	localKody: ReturnType<typeof createLocalKodyUpstream>
	server: PackageAppDevServer
}> {
	const host = input.host ?? '127.0.0.1'
	const attempts = input.attempts ?? 3
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		let kody: LocalKody | undefined
		let server: PackageAppDevServer | undefined
		try {
			const port = await reserveDevPort({
				host,
				port: defaultDevPort(input.manifest.kodyId),
				explicit: false,
			})
			kody = await startLocalKody({
				manifest: input.manifest,
				packageAppPort: port,
				...(input.simulation ? { simulation: input.simulation } : {}),
			})
			const localKody =
				input.createUpstream?.(kody) ??
				createLocalKodyUpstream({ kody, manifest: input.manifest })
			server = await startPackageAppDev(
				input.serverOptions({ kody, localKody, port }),
			)
			return { port, kody, localKody, server }
		} catch (error) {
			try {
				await server?.close()
			} catch {
				// Keep tearing down kody and preserve the startup error.
			}
			try {
				await kody?.close()
			} catch {
				// Preserve the startup error.
			}
			if (
				attempt < attempts &&
				error instanceof StructuredCliError &&
				error.code === 'dev_port_in_use'
			) {
				continue
			}
			throw error
		}
	}
	throw new Error('Failed to start local Kody dev server')
}

export async function waitFor<T>(
	probe: () => Promise<T | undefined>,
	label: string,
	timeoutMs = 15_000,
): Promise<T> {
	const started = Date.now()
	while (Date.now() - started < timeoutMs) {
		const value = await probe()
		if (value !== undefined) return value
		await sleep(15)
	}
	throw new Error(`Timed out waiting for ${label}`)
}
