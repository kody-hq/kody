/**
 * `kody dev --target mock` on the real local Kody: the URL the app reads from
 * `packageContext.clientModuleUrl` is the one the dev server serves, and
 * `kody.app.assets` edits reach `/_assets/` without restarting.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
	mkdir,
	mkdtemp,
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
import { resolveDevAuth } from '../src/dev-command.js'
import { defaultDevPort, reserveDevPort } from '../src/dev/dev-port.js'
import {
	createLocalKodyUpstream,
	startLocalKody,
} from '../src/dev/local-kody.js'
import { startPackageAppDev } from '../src/package-app-dev.js'
import { loadPackageManifest } from '../src/package-manifest.js'
import { waitFor } from './dev-server-harness.js'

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
	return new Promise<{ status: number; contentType: string; body: string }>(
		(resolve, reject) => {
			const req = request(url, { headers: { host } }, (res) => {
				let body = ''
				res.on('data', (chunk) => (body += chunk))
				res.on('end', () =>
					resolve({
						status: res.statusCode ?? 0,
						contentType: String(res.headers['content-type'] ?? ''),
						body,
					}),
				)
			})
			req.on('error', reject)
			req.end()
		},
	)
}

test(
	'kody dev --target mock serves the client module packageContext.clientModuleUrl names',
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
			'package.json': `${JSON.stringify(
				{
					name: '@danj/client-app',
					version: '0.0.0',
					type: 'module',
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
		const manifest = await loadPackageManifest(appRoot)
		const port = await reserveDevPort({
			host: '127.0.0.1',
			port: defaultDevPort(manifest.kodyId),
			explicit: false,
		})
		const auth = await resolveDevAuth({
			target: 'mock',
			token: 'mock',
			apiUrl: 'https://api.kody.codes',
			resetStorage: true,
			packageId: 'local:client-app',
		})
		const kody = await startLocalKody({ manifest, packageAppPort: port })
		try {
			const server = await startPackageAppDev({
				manifest,
				localKody: createLocalKodyUpstream({ kody, manifest }),
				token: auth.token,
				apiUrl: auth.apiUrl,
				target: 'mock',
				port,
				debounceMs: 20,
			})
			try {
				const host = new URL(server.hostedUrl).host
				const fetchClient = async () => {
					const page = await get(server.localUrl, host)
					assert.equal(page.status, 200, page.body)
					const clientModuleUrl = new URL(page.body)
					assert.equal(clientModuleUrl.origin, server.hostedUrl)
					return get(
						new URL(clientModuleUrl.pathname, server.localUrl).href,
						host,
					)
				}
				const client = await fetchClient()
				assert.equal(client.status, 200, client.body)
				assert.match(client.contentType, /^text\/javascript/)
				assert.match(client.body, /dataset\.client = "v1"/)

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

				const cssUrl = new URL('/_assets/app.css', server.localUrl).href
				assert.equal((await get(cssUrl, host)).body, 'body { color: red; }\n')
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
				await server.close()
			}
		} finally {
			await kody.close()
			await auth.closeMock?.()
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
			await rm(scratch, { recursive: true, force: true, maxRetries: 10 })
			await rm(cache, { recursive: true, force: true, maxRetries: 10 })
		}
	},
)
