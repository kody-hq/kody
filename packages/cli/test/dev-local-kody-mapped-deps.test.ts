/**
 * `kody dev --target mock` on the real local Kody: an app that imports
 * mapped local deps (`.kody/deps.json` and `package.json#kody.localDeps`),
 * one of them only through another, serves, and an edit to the deepest dep
 * reaches the app without restarting. A mapped dep from another scope stops
 * the sync before anything is saved.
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
	type LocalKody,
} from '../src/dev/local-kody.js'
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
		await writeFile(join(root, path), content)
	}
}

function packageFiles(input: {
	name: string
	source: string
	extra?: Record<string, unknown>
	files?: Record<string, string>
}) {
	const leaf = input.name.split('/')[1]
	return {
		'package.json': `${JSON.stringify(
			{
				name: input.name,
				version: '0.0.0',
				type: 'module',
				exports: { '.': './src/index.ts' },
				kody: { description: `${leaf} fixture`, ...input.extra },
			},
			null,
			2,
		)}\n`,
		'README.md': `# ${leaf}\n\nFixture.\n`,
		'AGENTS.md': `# ${leaf}\n\nTest fixture only.\n`,
		'src/index.ts': input.source,
		...input.files,
	}
}

function get(url: string, host: string) {
	return new Promise<{ status: number; body: string }>((resolve, reject) => {
		const req = request(url, { headers: { host } }, (res) => {
			let body = ''
			res.on('data', (chunk) => (body += chunk))
			res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
		})
		req.on('error', reject)
		req.end()
	})
}

test(
	'kody dev --target mock saves mapped local deps into local Kody and re-saves them on change',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const scratch = await realpath(
			await mkdtemp(join(tmpdir(), 'kody-dev-mapped-deps-')),
		)
		const cache = await mkdtemp(join(tmpdir(), 'kody-dev-mapped-deps-cache-'))
		const previousCache = process.env.KODY_CACHE_DIR
		process.env.KODY_CACHE_DIR = cache
		const appRoot = join(scratch, 'app')
		const tokenSource = (version: string) =>
			`export function token() {\n\treturn 'token ${version}'\n}\n`
		// The dep's own package.json name and kody.id differ from the name it
		// is mapped under, like a checkout of someone else's package.
		await writeTree(
			join(scratch, 'token'),
			packageFiles({
				name: '@upstream/tokens',
				extra: { id: 'tokens' },
				source: tokenSource('v1'),
			}),
		)
		await writeTree(
			join(scratch, 'auth'),
			packageFiles({
				name: '@danj/audible-auth',
				extra: { dependencies: { '@danj/token': '*' } },
				source: `import { token } from 'kody:@danj/token'\n\nexport function auth() {\n\treturn 'auth with ' + token()\n}\n`,
			}),
		)
		await writeTree(appRoot, {
			...packageFiles({
				name: '@danj/app',
				source: "export default async function main() {\n\treturn 'ok'\n}\n",
				extra: {
					app: { entry: 'src/app.ts', assets: './public' },
					dependencies: { '@danj/audible-auth': '*' },
					localDeps: { '@danj/token': '../token' },
				},
				files: {
					'src/app.ts': `import { auth } from 'kody:@danj/audible-auth'\n\nexport default {\n\tasync fetch() {\n\t\treturn new Response(auth())\n\t}\n}\n`,
					'public/client.983fd0.js': 'export default "fixture asset"\n',
				},
			}),
			'.kody/deps.json': `${JSON.stringify({ '@danj/audible-auth': '../auth' })}\n`,
		})
		const manifest = await loadPackageManifest(appRoot)
		const auth = await resolveDevAuth({
			target: 'mock',
			token: 'mock',
			apiUrl: 'https://api.kody.codes',
			resetStorage: true,
			packageId: 'local:app',
		})
		let kody: LocalKody | undefined
		let server: PackageAppDevServer | undefined
		try {
			const started = await startLocalKodyPackageAppDev({
				manifest,
				createUpstream: (localKodyHandle) =>
					createLocalKodyUpstream({
						kody: localKodyHandle,
						manifest,
						fetchFn(url, init) {
							assert.notEqual(new URL(String(url)).pathname, '/v1/packages')
							return fetch(url, init)
						},
					}),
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
			const first = await get(server.localUrl, host)
			assert.equal(first.status, 200, first.body)
			assert.equal(first.body, 'auth with token v1')
			assert.deepEqual(
				await get(
					new URL('/_assets/client.983fd0.js', server.localUrl).href,
					host,
				),
				{ status: 200, body: 'export default "fixture asset"\n' },
			)

			const tokenPath = join(scratch, 'token/src/index.ts')
			await writeFile(`${tokenPath}.next`, tokenSource('v2'))
			await rename(`${tokenPath}.next`, tokenPath)
			await waitFor(
				async () => {
					const next = await get(server!.localUrl, host)
					return next.body === 'auth with token v2' ? next : undefined
				},
				'the edited mapped dep to reach the app',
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

test(
	'kody dev --target mock says to map an unmapped import from the app scope, not to fork it',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const scratch = await realpath(
			await mkdtemp(join(tmpdir(), 'kody-dev-unmapped-dep-')),
		)
		const cache = await mkdtemp(join(tmpdir(), 'kody-dev-unmapped-dep-cache-'))
		const previousCache = process.env.KODY_CACHE_DIR
		process.env.KODY_CACHE_DIR = cache
		const appRoot = join(scratch, 'app')
		await writeTree(
			appRoot,
			packageFiles({
				name: '@danj/app',
				source: "export default async function main() {\n\treturn 'ok'\n}\n",
				extra: {
					app: { entry: 'src/app.ts' },
					dependencies: { '@danj/audible-auth': '*' },
				},
				files: {
					'src/app.ts': `import { auth } from 'kody:@danj/audible-auth'\n\nexport default {\n\tasync fetch() {\n\t\treturn new Response(auth())\n\t}\n}\n`,
				},
			}),
		)
		const manifest = await loadPackageManifest(appRoot)
		const port = await reserveDevPort({
			host: '127.0.0.1',
			port: defaultDevPort(manifest.kodyId),
			explicit: false,
		})
		const kody = await startLocalKody({ manifest, packageAppPort: port })
		try {
			const upstream = createLocalKodyUpstream({ kody, manifest })
			await assert.rejects(upstream.sync(), (error: Error) => {
				assert.match(
					error.message,
					/Saved package "@danj\/audible-auth" was not found in this org\. No package by that name is saved in @danj: check the name, or save it there first\./,
				)
				assert.match(
					error.message,
					/\nTip: kody dev saves into an empty local @danj, so @danj\/audible-auth is there only if this package maps it\. Map it in \.kody\/deps\.json \(or package\.json#kody\.localDeps\) to a local checkout of @danj\/audible-auth, then save again\.$/,
				)
				assert.doesNotMatch(error.message, /communityFork/)
				return true
			})
		} finally {
			await kody.close()
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
			await rm(scratch, { recursive: true, force: true, maxRetries: 10 })
			await rm(cache, { recursive: true, force: true, maxRetries: 10 })
		}
	},
)

test(
	'kody dev --target mock refuses to save a mapped dep that imports a file outside its folder',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const scratch = await realpath(
			await mkdtemp(join(tmpdir(), 'kody-dev-outside-import-')),
		)
		const cache = await mkdtemp(
			join(tmpdir(), 'kody-dev-outside-import-cache-'),
		)
		const previousCache = process.env.KODY_CACHE_DIR
		process.env.KODY_CACHE_DIR = cache
		const appRoot = join(scratch, 'app')
		await writeTree(scratch, {
			'shared/greet.ts':
				"export function greet(name: string) {\n\treturn 'hi ' + name\n}\n",
		})
		await writeTree(
			join(scratch, 'greeter'),
			packageFiles({
				name: '@danj/greeter',
				source: `import { greet } from '../../shared/greet.ts'\n\nexport function hello() {\n\treturn greet('app')\n}\n`,
			}),
		)
		await writeTree(appRoot, {
			...packageFiles({
				name: '@danj/app',
				source: "export default async function main() {\n\treturn 'ok'\n}\n",
				extra: {
					app: { entry: 'src/app.ts' },
					dependencies: { '@danj/greeter': '*' },
				},
				files: {
					'src/app.ts': `import { hello } from 'kody:@danj/greeter'\n\nexport default {\n\tasync fetch() {\n\t\treturn new Response(hello())\n\t}\n}\n`,
				},
			}),
			'.kody/deps.json': `${JSON.stringify({ '@danj/greeter': '../greeter' })}\n`,
		})
		const manifest = await loadPackageManifest(appRoot)
		const port = await reserveDevPort({
			host: '127.0.0.1',
			port: defaultDevPort(manifest.kodyId),
			explicit: false,
		})
		const kody = await startLocalKody({ manifest, packageAppPort: port })
		try {
			const upstream = createLocalKodyUpstream({ kody, manifest })
			await assert.rejects(upstream.sync(), (error: Error) => {
				assert.match(
					error.message,
					/^Saving mapped local dep @danj\/greeter \(.*greeter\) into local Kody failed: /,
				)
				assert.match(
					error.message,
					/import relative module\(s\) outside the package folder: "\.\.\/\.\.\/shared\/greet\.ts" in "src\/index\.ts"\. A package only bundles files inside its own folder \(the one with its package\.json\), so move or copy the file\(s\) into the package, import them from there, then publish again\./,
				)
				return true
			})
		} finally {
			await kody.close()
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
			await rm(scratch, { recursive: true, force: true, maxRetries: 10 })
			await rm(cache, { recursive: true, force: true, maxRetries: 10 })
		}
	},
)

test(
	'kody dev --target mock shows an uncaught handler error with its stack on the 500 page and in status',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const scratch = await realpath(
			await mkdtemp(join(tmpdir(), 'kody-dev-handler-throw-')),
		)
		const cache = await mkdtemp(join(tmpdir(), 'kody-dev-handler-throw-cache-'))
		const previousCache = process.env.KODY_CACHE_DIR
		process.env.KODY_CACHE_DIR = cache
		const appRoot = join(scratch, 'app')
		await writeTree(
			appRoot,
			packageFiles({
				name: '@danj/app',
				source: "export default async function main() {\n\treturn 'ok'\n}\n",
				extra: { app: { entry: 'src/app.ts' } },
				files: {
					'src/app.ts': `function explode(): never {\n\tthrow new Error('boom from /throw')\n}\n\nexport default {\n\tasync fetch(request: Request) {\n\t\tif (new URL(request.url).pathname === '/throw-string') throw 'plain kaboom'\n\t\texplode()\n\t}\n}\n`,
				},
			}),
		)
		const manifest = await loadPackageManifest(appRoot)
		const auth = await resolveDevAuth({
			target: 'mock',
			token: 'mock',
			apiUrl: 'https://api.kody.codes',
			resetStorage: true,
			packageId: 'local:app',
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
			const crashed = await get(new URL('/throw', server.localUrl).href, host)
			assert.equal(crashed.status, 500, crashed.body)
			assert.match(crashed.body, /Error: boom from \/throw/)
			assert.match(crashed.body, /\n\s+at explode /)
			const lastError = server.status().lastError
			assert.equal(lastError?.kind, 'runtime')
			assert.equal(lastError?.message, 'Error: boom from /throw')
			assert.match(
				lastError?.stack ?? '',
				/^Error: boom from \/throw\n\s+at explode /,
			)
			const thrownString = await get(
				new URL('/throw-string', server.localUrl).href,
				host,
			)
			assert.equal(thrownString.status, 500)
			assert.match(thrownString.body, /plain kaboom/)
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

test('kody dev --target mock stops before saving when a mapped dep is from another scope', async () => {
	const scratch = await realpath(
		await mkdtemp(join(tmpdir(), 'kody-dev-foreign-dep-')),
	)
	try {
		const appRoot = join(scratch, 'app')
		await writeTree(
			join(scratch, 'shared'),
			packageFiles({
				name: '@someone/shared',
				source: `export function shared() {\n\treturn 'shared'\n}\n`,
			}),
		)
		await writeTree(appRoot, {
			...packageFiles({
				name: '@danj/app',
				source: `import { shared } from 'kody:@someone/shared'\n\nexport default async function main() {\n\treturn shared()\n}\n`,
				extra: {
					dependencies: { '@someone/shared': '*' },
					localDeps: { '@someone/shared': '../shared' },
				},
			}),
		})
		const fetched: Array<string> = []
		const upstream = createLocalKodyUpstream({
			kody: {
				origin: 'http://127.0.0.1:9',
				apiToken: 'local',
			} as unknown as LocalKody,
			manifest: await loadPackageManifest(appRoot),
			fetchFn: (async (url: string | URL | Request) => {
				fetched.push(String(url))
				throw new Error('nothing should be saved')
			}) as typeof fetch,
		})
		await assert.rejects(upstream.sync(), (error: Error) => {
			assert.equal(
				error.message,
				[
					"Mapped local deps must be in the app's own scope (@danj). Local Kody can only save deps in the app's scope, like hosted Kody, where imports resolve only within the caller's org.",
					`- @someone/shared (mapped to ${join(scratch, 'shared')}): fork it into @danj, for example as @danj/shared, then import and map that copy.`,
				].join('\n'),
			)
			return true
		})
		assert.deepEqual(fetched, [])
		// Still watched, so fixing the mapping rebuilds.
		assert.ok(
			upstream.watchPaths().includes(join(scratch, 'shared', 'src/index.ts')),
		)
	} finally {
		await rm(scratch, { recursive: true, force: true })
	}
})

test('a refused local Kody save names every item of the full refusal, not the cut last_error', async () => {
	const scratch = await realpath(
		await mkdtemp(join(tmpdir(), 'kody-local-refusal-')),
	)
	const root = join(scratch, 'package')
	const previousGitConfig = process.env.GIT_CONFIG_GLOBAL
	try {
		await writeTree(
			root,
			packageFiles({
				name: '@danj/stamp-app',
				source: 'export default async function main() { return null }\n',
			}),
		)
		const remote = join(scratch, 'remote.git')
		execFileSync('git', ['init', '--quiet', '--bare', remote])
		process.env.GIT_CONFIG_GLOBAL = join(scratch, 'gitconfig')
		const keys = Array.from({ length: 40 }, (_, index) => `login-key-${index}`)
		const refusal = [
			'Credential stamp publish gate (issue #3836 phase 1):',
			'Publish failed. Fix each item below, then publish again.',
			...keys.map(
				(key) =>
					`- src/login.ts: credential("${key}") has no kody.credentials slot with a description.`,
			),
			'Declare each need in kody.credentials with a real description.'.repeat(
				20,
			),
		].join('\n')
		const upstream = createLocalKodyUpstream({
			kody: {
				origin: 'http://127.0.0.1:9',
				apiToken: 'local',
			} as unknown as LocalKody,
			manifest: await loadPackageManifest(root),
			runJobs: true,
			fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
				const call = JSON.parse(String(init?.body))
				switch (call.path[1]) {
					case 'packageGetGitRemote':
						return Response.json({
							result: {
								package_id: 'pkg-1',
								remote,
								git_extra_header: 'X-Test: local',
							},
						})
					case 'packagePublishExternalPush':
						return Response.json({
							result: { status: 'dispatched', workflow_id: 'workflow-1' },
						})
					case 'packageRunResult':
						return Response.json({
							result: {
								status: 'errored',
								last_error: `Publish workflow: packagePublishExternalPush returned checks_failed: credentials: ${refusal.slice(0, 600)}`,
								result: {
									status: 'checks_failed',
									failed_checks: [
										{ kind: 'credentials', ok: false, message: refusal },
									],
									manifest: null,
								},
							},
						})
					default:
						throw new Error(`Unexpected capability: ${call.path[1]}`)
				}
			}) as typeof fetch,
		})
		await assert.rejects(upstream.sync(), (error: Error) => {
			assert.match(
				error.message,
				/^Saving the working tree into local Kody failed: Publish checks failed\.\n- credentials: Credential stamp publish gate/,
			)
			for (const key of keys) {
				assert.ok(error.message.includes(`credential("${key}")`), key)
			}
			return true
		})
	} finally {
		if (previousGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL
		else process.env.GIT_CONFIG_GLOBAL = previousGitConfig
		await rm(scratch, { recursive: true, force: true })
	}
})

test('local Kody sync rejects missing, empty and reserved Git-ignored app output before saving', async (t) => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'kody-dev-assets-')))
	t.after(() => rm(root, { recursive: true, force: true }))
	await writeTree(
		root,
		packageFiles({
			name: '@danj/media-app',
			source: 'export default async () => null\n',
			extra: {
				app: { entry: './src/app.ts', assets: { directory: './kody/public' } },
			},
			files: {
				'.gitignore': '/kody/public/\n',
				'src/app.ts': 'export default { fetch: () => new Response("ok") }\n',
			},
		}),
	)
	execFileSync('git', ['init', '--quiet', root])
	const upstream = createLocalKodyUpstream({
		kody: {
			origin: 'http://127.0.0.1:9',
			apiToken: 'local',
		} as unknown as LocalKody,
		manifest: await loadPackageManifest(root),
		runJobs: true,
		fetchFn: async () =>
			assert.fail('invalid app output reached the local Git sync'),
	})
	await assert.rejects(upstream.sync(), /No publishable files/)
	const dir = join(root, 'kody/public')
	await mkdir(dir, { recursive: true })
	await assert.rejects(upstream.sync(), /No publishable files/)
	await writeFile(join(dir, '__version.json'), '{}')
	await assert.rejects(upstream.sync(), /Reserved or unsafe/)
})

test('local Kody sync omits binary-only and .kodyignore-excluded assets from the saved manifest', async () => {
	const scratch = await realpath(
		await mkdtemp(join(tmpdir(), 'kody-local-binary-assets-')),
	)
	const root = join(scratch, 'package')
	const previousGitConfig = process.env.GIT_CONFIG_GLOBAL
	try {
		await writeTree(
			root,
			packageFiles({
				name: '@danj/media-app',
				source: 'export default async function main() { return null }\n',
				extra: {
					app: { entry: './src/app.ts', assets: './public' },
				},
				files: {
					'src/app.ts': 'export default { fetch: () => new Response("ok") }\n',
				},
			}),
		)
		await mkdir(join(root, 'public'), { recursive: true })
		await writeFile(
			join(root, 'public/clip.mp4'),
			Buffer.from([0x00, 0x00, 0x00, 0x18, 0xff, 0xfe]),
		)
		const remote = join(scratch, 'remote.git')
		execFileSync('git', ['init', '--quiet', '--bare', remote])
		const gitConfig = join(scratch, 'gitconfig')
		const hooks = join(scratch, 'hooks')
		await mkdir(hooks)
		await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', {
			mode: 0o755,
		})
		await writeFile(join(hooks, 'pre-push'), '#!/bin/sh\nexit 1\n', {
			mode: 0o755,
		})
		for (const [key, value] of [
			['commit.gpgsign', 'true'],
			['gpg.program', join(scratch, 'missing-gpg')],
			['core.hooksPath', hooks],
		]) {
			execFileSync('git', ['config', '--file', gitConfig, key!, value!])
		}
		process.env.GIT_CONFIG_GLOBAL = gitConfig
		const calls: Array<unknown> = []
		let polls = 0
		let losePollResponses = false
		const upstream = createLocalKodyUpstream({
			kody: {
				origin: 'http://127.0.0.1:9',
				apiToken: 'local',
			} as unknown as LocalKody,
			manifest: await loadPackageManifest(root),
			runJobs: true,
			fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
				assert.equal(new URL(String(url)).pathname, '/v1/capability-proxy/call')
				const call = JSON.parse(String(init?.body))
				calls.push(call)
				switch (call.path[1]) {
					case 'packageGetGitRemote':
						return Response.json({
							result: {
								package_id: 'pkg-1',
								remote,
								git_extra_header: 'X-Test: local',
							},
						})
					case 'packagePublishExternalPush':
						return Response.json({
							result: { status: 'dispatched', workflow_id: 'workflow-1' },
						})
					case 'packageRunResult':
						polls++
						if (polls === 1 || losePollResponses) {
							return new Response(null, { status: 500 })
						}
						return Response.json({
							result: { status: 'complete', result: { status: 'published' } },
						})
					default:
						throw new Error(`Unexpected capability: ${call.path[1]}`)
				}
			}) as typeof fetch,
		})
		await upstream.sync()
		assert.equal(upstream.packageId(), 'pkg-1')
		assert.deepEqual(calls, [
			{
				path: ['kody', 'packageGetGitRemote'],
				args: [{ name: '@danj/media-app', create: true, scope: 'write' }],
			},
			{
				path: ['kody', 'packagePublishExternalPush'],
				args: [
					{
						package_id: 'pkg-1',
						allow_force: true,
						confirm_destructive_overwrite: true,
					},
				],
			},
			...Array.from({ length: 2 }, () => ({
				path: ['kody', 'packageRunResult'],
				args: [{ workflow_id: 'workflow-1' }],
			})),
		])
		const readGit = (args: Array<string>) =>
			execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' })
		const parsed = JSON.parse(readGit(['show', 'main:package.json'])) as {
			kody?: { app?: { entry?: string; assets?: string } }
		}
		assert.equal(parsed.kody?.app?.entry, './src/app.ts')
		assert.equal(
			parsed.kody?.app?.assets,
			undefined,
			'kody.app.assets should be omitted when no asset is synced',
		)
		assert.ok(
			!readGit(['ls-tree', '-r', '--name-only', 'main']).includes('public/'),
			'no placeholder or media bytes should be synced under public/',
		)
		losePollResponses = true
		await assert.rejects(
			upstream.sync(),
			/Local Kody packageRunResult failed \(HTTP 500\): no response body/,
		)
		assert.equal(polls, 6)
		// Development serves the real directory even when the package owner
		// excludes all of its files from the publish snapshot.
		losePollResponses = false
		await writeFile(join(root, '.kodyignore'), '/public/\n')
		await writeFile(join(root, 'public/app.css'), 'body { color: red; }')
		execFileSync('git', ['init', '--quiet', root])
		for (const tracked of [false, true]) {
			if (tracked) execFileSync('git', ['-C', root, 'add', '-f', 'public'])
			await upstream.sync()
			assert.equal(
				JSON.parse(readGit(['show', 'main:package.json'])).kody.app.assets,
				undefined,
			)
			assert.doesNotMatch(
				readGit(['ls-tree', '-r', '--name-only', 'main']),
				/public\//,
			)
		}
	} finally {
		if (previousGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL
		else process.env.GIT_CONFIG_GLOBAL = previousGitConfig
		await rm(scratch, { recursive: true, force: true })
	}
})
