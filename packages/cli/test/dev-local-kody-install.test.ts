import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import {
	ensureDevRuntime,
	resolveDevRuntimeTag,
	startLocalKody,
} from '../src/dev/local-kody.js'
import { readPackageVersion } from '../src/package-info.js'
import { StructuredCliError } from '../src/structured-error.js'

test('the npm contract lookup ignores project config and forces plain output', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-runtime-registry-'))
	const project = join(root, 'project')
	const cwd = process.cwd()
	const server = createServer((request, response) => {
		assert.match(request.url ?? '', /@kodycodes%2fdev-runtime/i)
		response.setHeader('Content-Type', 'application/json')
		response.end(
			JSON.stringify({
				'dist-tags': { 'cli-v1': '3.80.0' },
				versions: {
					'3.80.0': { name: '@kodycodes/dev-runtime', version: '3.80.0' },
				},
			}),
		)
	})
	try {
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		const address = server.address()
		assert(address && typeof address === 'object')
		await mkdir(project)
		await writeFile(join(project, 'package.json'), '{"private":true}\n')
		await writeFile(
			join(project, '.npmrc'),
			'@kodycodes:registry=http://127.0.0.1:1\n',
		)
		await writeFile(join(root, '.npmrc'), 'json=true\n')
		process.chdir(project)
		assert.equal(
			await resolveDevRuntimeTag({
				...process.env,
				HOME: root,
				USERPROFILE: root,
				npm_config_registry: '',
				NPM_CONFIG_REGISTRY: `http://127.0.0.1:${address.port}`,
				NPM_CONFIG_CACHE: join(root, 'cache'),
			}),
			'3.80.0',
		)
	} finally {
		process.chdir(cwd)
		await new Promise<void>((resolve) => server.close(() => resolve()))
		await rm(root, { recursive: true, force: true })
	}
})

test('old exact installs and contract-selected runtimes use the exact-version cache', async () => {
	const cache = await mkdtemp(join(tmpdir(), 'kody-runtime-contract-'))
	const installed: Array<string> = []
	const env = { KODY_CACHE_DIR: cache }
	async function installInto(staging: string, spec: string) {
		installed.push(spec)
		const entry = join(
			staging,
			'node_modules',
			'@kodycodes',
			'dev-runtime',
			'dist',
			'index.js',
		)
		await mkdir(dirname(entry), { recursive: true })
		await writeFile(entry, '')
	}
	try {
		const old = await ensureDevRuntime({ env, version: '3.70.0', installInto })
		const current = await ensureDevRuntime({
			env,
			resolveTag: async () => '3.80.0',
			installInto,
		})
		const offline = await ensureDevRuntime({
			env,
			resolveTag: async () => {
				throw new Error('offline')
			},
			installInto,
		})
		assert.notEqual(old, current)
		assert.equal(offline, current)
		assert.deepEqual(installed, [
			'@kodycodes/dev-runtime@3.70.0',
			'@kodycodes/dev-runtime@3.80.0',
		])
	} finally {
		await rm(cache, { recursive: true, force: true })
	}
})

const npmStderr = {
	'404':
		'npm error code E404\nnpm error 404 Not Found - GET https://registry.example/@kodycodes%2fdev-runtime',
	'version missing':
		'npm error code ETARGET\nnpm error notarget No matching version found for @kodycodes/dev-runtime@9.9.9.',
	offline:
		'npm error code ENOTFOUND\nnpm error network request to https://registry.example failed',
	'install error': 'npm error code EACCES\nnpm error permission denied',
	'dependency missing':
		'npm error code ETARGET\nnpm error notarget No matching version found for wrangler@99.0.0.',
} as const

for (const scenario of Object.keys(npmStderr) as Array<
	keyof typeof npmStderr
>) {
	test(`runtime install failure diagnoses npm: ${scenario}`, async (t) => {
		const cache = await mkdtemp(join(tmpdir(), 'kody-install-'))
		const existsSync = fs.existsSync
		t.mock.method(
			fs,
			'existsSync',
			(path: Parameters<typeof fs.existsSync>[0]) =>
				String(path).includes('dev-runtime') ? false : existsSync(path),
		)
		t.mock.method(childProcess, 'spawn', () => {
			const child = new EventEmitter()
			const stderr = new PassThrough()
			Object.assign(child, { stderr })
			queueMicrotask(() => {
				stderr.emit('data', Buffer.from(npmStderr[scenario]))
				child.emit('close', 1)
			})
			return child
		})
		syncBuiltinESMExports()
		try {
			await assert.rejects(
				startLocalKody({
					manifest: {
						root: cache,
						packageJsonPath: join(cache, 'package.json'),
						name: '@test/app',
						kodyId: 'app',
						exports: {},
						dev: { ignore: [] },
						jobs: {},
						webhooks: {},
						subscriptions: {},
					},
					packageAppPort: 3000,
					env: { XDG_CACHE_HOME: cache },
				}),
				(error: unknown) => {
					assert.ok(error instanceof StructuredCliError)
					if (
						(scenario === '404' || scenario === 'version missing') &&
						readPackageVersion() === '0.0.0-semantically-released'
					) {
						assert.equal(
							error.toJSON().message,
							'@kodycodes/dev-runtime@0.0.0-semantically-released is an unreleased checkout version and is not on npm.',
						)
						assert.match(
							error.fix ?? '',
							/pnpm --filter @kodycodes\/dev-runtime run build/,
						)
						assert.match(error.fix ?? '', /KODY_DEV_RUNTIME_DIR/)
					} else if (scenario === '404' || scenario === 'version missing') {
						assert.equal(
							error.toJSON().message,
							`@kodycodes/dev-runtime@${readPackageVersion()} is not on npm yet (release still propagating).`,
						)
						assert.equal(
							error.fix,
							'Retry in a few minutes or pin the previous CLI version.',
						)
					} else if (scenario === 'offline') {
						assert.match(error.fix ?? '', /Connect to the network/)
					} else {
						assert.doesNotMatch(
							error.fix ?? '',
							/Connect to the network|pin the previous/,
						)
					}
					return true
				},
			)
		} finally {
			t.mock.restoreAll()
			syncBuiltinESMExports()
			await rm(cache, { recursive: true, force: true })
		}
	})
}
