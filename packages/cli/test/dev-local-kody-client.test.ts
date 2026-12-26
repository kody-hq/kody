/**
 * `kody dev --target mock` on the real local Kody: the URL the app reads from
 * `packageContext.clientModuleUrl` is the one the dev server serves, and
 * `kody.app.assets` files (binary ones too) are served fresh from disk.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveDevAuth, runDevJob } from '../src/dev-command.js'
import type { LocalKody } from '../src/dev/local-kody.js'
import type { PackageAppDevServer } from '../src/package-app-dev.js'
import { loadPackageManifest } from '../src/package-manifest.js'
import { startLocalKodyPackageAppDev, waitFor } from './dev-server-harness.js'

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

function get(url: string, host: string) {
	return new Promise<{
		status: number
		contentType: string
		cacheControl: string
		body: string
	}>((resolve, reject) => {
		const req = request(url, { headers: { host } }, (res) => {
			let body = ''
			res.on('data', (chunk) => (body += chunk))
			res.on('end', () =>
				resolve({
					status: res.statusCode ?? 0,
					contentType: String(res.headers['content-type'] ?? ''),
					cacheControl: String(res.headers['cache-control'] ?? ''),
					body,
				}),
			)
		})
		req.on('error', reject)
		req.end()
	})
}

function getBytes(url: string, host: string) {
	return new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
		const req = request(url, { headers: { host } }, (res) => {
			const chunks: Array<Buffer> = []
			res.on('data', (chunk: Buffer) => chunks.push(chunk))
			res.on('end', () =>
				resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }),
			)
		})
		req.on('error', reject)
		req.end()
	})
}

test(
	'a standalone dev job keeps local Kody alive after the bounded wait',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const root = await realpath(await mkdtemp(join(tmpdir(), 'kody-dev-job-')))
		const previousCache = process.env.KODY_CACHE_DIR
		const previousStub = process.env.KODY_DEV_STUB_RUNTIME
		process.env.KODY_CACHE_DIR = join(root, 'cache')
		delete process.env.KODY_DEV_STUB_RUNTIME
		const cwd = join(root, 'package')
		try {
			await writeTree(cwd, {
				'package.json': JSON.stringify({
					name: '@local/standalone-job',
					version: '0.0.0',
					type: 'module',
					exports: { '.': './job.ts' },
					kody: {
						description: 'Standalone dev job fixture',
						jobs: {
							slow: {
								entry: './job.ts',
								schedule: { type: 'interval', every: '1d' },
								enabled: false,
							},
						},
					},
				}),
				'README.md': '# Standalone job fixture\n',
				'AGENTS.md': '# Agents\n\nLocal fixture only.\n',
				'job.ts': `export default async function job() {
					await new Promise(resolve => setTimeout(resolve, 48_000))
					return { finished: true }
				}`,
			})
			let output = ''
			assert.equal(
				await runDevJob({
					target: 'mock',
					auth: { token: 'mock', apiUrl: 'https://api.kody.codes' },
					cwd,
					jobName: 'slow',
					json: true,
					io: {
						stdout: (text) => {
							output += text
						},
						stderr: () => {},
					},
				}),
				0,
			)
			const settled = JSON.parse(output)
			assert.equal(settled.status, 'completed', output)
			assert.deepEqual(settled.execution?.result, { finished: true }, output)
			assert.equal(settled.job?.last_run_status, 'success', output)
		} finally {
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
			if (previousStub === undefined) delete process.env.KODY_DEV_STUB_RUNTIME
			else process.env.KODY_DEV_STUB_RUNTIME = previousStub
			await rm(root, { recursive: true, force: true, maxRetries: 10 })
		}
	},
)

test(
	'kody dev --target mock serves the client module and generated Git-ignored assets from disk',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const scratch = await realpath(
			await mkdtemp(join(tmpdir(), 'kody-dev-client-')),
		)
		const cache = await mkdtemp(join(tmpdir(), 'kody-dev-client-cache-'))
		const previousCache = process.env.KODY_CACHE_DIR
		process.env.KODY_CACHE_DIR = cache
		const appRoot = join(scratch, 'app')
		await writeTree(appRoot, {
			'.gitignore': '/public/\n',
			'package.json': `${JSON.stringify(
				{
					name: '@danj/client-app',
					version: '0.0.0',
					type: 'module',
					scripts: { 'kody:build-assets': 'exit 73' },
					exports: { '.': './src/index.ts' },
					kody: {
						description: 'client-app fixture',
						app: {
							entry: './src/app.ts',
							client: './src/client.js',
							assets: './public',
						},
					},
				},
				null,
				2,
			)}\n`,
			'README.md': '# client-app\n\nFixture.\n',
			'AGENTS.md': '# client-app\n\nTest fixture only.\n',
			'src/index.ts':
				"export default async function main() {\n\treturn 'ok'\n}\n",
			'src/app.ts': `import { packageContext } from 'kody:runtime'\n\nexport default {\n\tasync fetch() {\n\t\treturn new Response(String(packageContext?.clientModuleUrl))\n\t}\n}\n`,
			'src/client.js': "document.body.dataset.client = 'v1'\n",
			'public/app.css': 'body { color: red; }\n',
		})
		const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])
		await writeFile(join(appRoot, 'public/logo.png'), png)
		execFileSync('git', ['init', '--quiet', appRoot])
		const originalManifest = await readFile(
			join(appRoot, 'package.json'),
			'utf8',
		)
		const manifest = await loadPackageManifest(appRoot)
		const auth = await resolveDevAuth({
			target: 'mock',
			token: 'mock',
			apiUrl: 'https://api.kody.codes',
			resetStorage: true,
			packageId: 'local:client-app',
		})
		let kody: LocalKody | undefined
		let server: PackageAppDevServer | undefined
		try {
			const started = await startLocalKodyPackageAppDev({
				manifest,
				serverOptions: ({ localKody, port }) => ({
					manifest,
					localKody,
					token: auth.token,
					apiUrl: auth.apiUrl,
					target: 'mock',
					port,
					debounceMs: 20,
				}),
			})
			kody = started.kody
			server = started.server
			const host = new URL(server.hostedUrl).host
			const fetchClient = async () => {
				const page = await get(server!.localUrl, host)
				assert.equal(page.status, 200, page.body)
				const clientModuleUrl = new URL(page.body)
				assert.equal(clientModuleUrl.origin, server!.hostedUrl)
				return get(
					new URL(clientModuleUrl.pathname, server!.localUrl).href,
					host,
				)
			}
			const client = await fetchClient()
			assert.equal(client.status, 200, client.body)
			assert.match(client.contentType, /^text\/javascript/)
			assert.match(client.body, /dataset\.client\s*=\s*"v1"/)

			await writeTree(appRoot, {
				'src/client.js': "document.body.dataset.client = 'v2'\n",
			})
			await waitFor(
				async () => {
					const next = await fetchClient()
					return next.status === 200 && next.body.includes('"v2"')
						? next
						: undefined
				},
				'the edited client to be served at the new clientModuleUrl',
				60_000,
			)

			const version = await get(
				new URL('/_assets/__version.json', server.localUrl).href,
				host,
			)
			assert.equal(version.status, 200, version.body)
			assert.equal(
				JSON.parse(version.body).clientModuleUrl,
				(await get(server.localUrl, host)).body,
			)

			const logo = await getBytes(
				new URL('/_assets/logo.png', server.localUrl).href,
				host,
			)
			assert.equal(logo.status, 200)
			assert.deepEqual(logo.body, png)
			assert.equal(
				await readFile(join(appRoot, 'package.json'), 'utf8'),
				originalManifest,
			)

			const cssUrl = new URL('/_assets/app.css', server.localUrl).href
			const css = await get(cssUrl, host)
			assert.equal(css.body, 'body { color: red; }\n')
			assert.equal(css.cacheControl, 'no-store')
			await writeTree(appRoot, {
				'public/app.css': 'body { color: blue; }\n',
			})
			await waitFor(
				async () => {
					const next = await get(cssUrl, host)
					return next.body === 'body { color: blue; }\n' ? next : undefined
				},
				'the edited asset to reach /_assets/',
				60_000,
			)
		} finally {
			await server?.close()
			await kody?.close()
			await auth.closeMock?.()
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
			await rm(scratch, { recursive: true, force: true, maxRetries: 10 })
			await rm(cache, { recursive: true, force: true, maxRetries: 10 })
		}
	},
)
