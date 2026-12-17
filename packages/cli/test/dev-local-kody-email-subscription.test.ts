/**
 * `kody dev --target mock` on the real local Kody for an app whose package
 * subscribes to inbound email. Local Kody never turns that subscription on by
 * itself (it runs only for a sender someone approves), so the app still serves
 * and the save says how to approve it.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveDevAuth } from '../src/dev-command.js'
import {
	createLocalKodyUpstream,
	type LocalKody,
} from '../src/dev/local-kody.js'
import type { PackageAppDevServer } from '../src/package-app-dev.js'
import { loadPackageManifest } from '../src/package-manifest.js'
import { startLocalKodyPackageAppDev } from './dev-server-harness.js'

const devRuntimeBuilt = existsSync(
	join(
		dirname(fileURLToPath(import.meta.url)),
		'../../dev-runtime/dist/index.js',
	),
)

const emailTopic = 'email.message.received'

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
	'kody dev --target mock serves an app whose package subscribes to inbound email',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const root = await realpath(
			await mkdtemp(join(tmpdir(), 'kody-dev-email-subscription-')),
		)
		const cache = await mkdtemp(join(tmpdir(), 'kody-dev-email-cache-'))
		const previousCache = process.env.KODY_CACHE_DIR
		process.env.KODY_CACHE_DIR = cache
		const files: Record<string, string> = {
			'package.json': `${JSON.stringify(
				{
					name: '@danj/inbox',
					version: '0.0.0',
					type: 'module',
					exports: { '.': './src/index.ts' },
					kody: {
						description: 'inbox fixture',
						app: { entry: 'src/app.ts' },
						subscriptions: { [emailTopic]: { handler: './src/on-email.ts' } },
					},
				},
				null,
				2,
			)}\n`,
			'README.md': '# inbox\n\nFixture.\n',
			'AGENTS.md': '# inbox\n\nTest fixture only.\n',
			'src/index.ts':
				"export default async function main() {\n\treturn 'ok'\n}\n",
			'src/on-email.ts':
				'export default async function onEmail() {\n\treturn null\n}\n',
			'src/app.ts':
				"export default {\n\tasync fetch() {\n\t\treturn new Response('inbox app')\n\t}\n}\n",
		}
		for (const [path, content] of Object.entries(files)) {
			await mkdir(dirname(join(root, path)), { recursive: true })
			await writeFile(join(root, path), content)
		}
		const manifest = await loadPackageManifest(root)
		const auth = await resolveDevAuth({
			target: 'mock',
			token: 'mock',
			apiUrl: 'https://api.kody.codes',
			resetStorage: true,
			packageId: 'local:inbox',
		})
		const warnings: Array<string> = []
		let kody: LocalKody | undefined
		let server: PackageAppDevServer | undefined
		try {
			const started = await startLocalKodyPackageAppDev({
				manifest,
				createUpstream: (localKodyHandle) =>
					createLocalKodyUpstream({
						kody: localKodyHandle,
						manifest,
						onWarning: (message) => warnings.push(message),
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
			const { localKody } = started
			const host = new URL(server.hostedUrl).host
			const first = await get(server.localUrl, host)
			assert.equal(first.status, 200, first.body)
			assert.equal(first.body, 'inbox app')
			assert.equal(warnings.length, 1, warnings.join('\n'))
			assert.match(
				warnings[0] ?? '',
				/^Subscription "email\.message\.received" stays off in local Kody until you approve a sender; the app still serves\. Subscription "email\.message\.received" runs only for a sender you approve\. Approve it at http:\/\/localhost:\d+\/@danj\/inbox\/approve-credentials\?enable=subscription%3Aemail\.message\.received /,
			)
			const listed = (await localKody.call('enablementList', {
				includeOff: true,
			})) as { enablements?: Array<{ triggerName: string }> }
			assert.deepEqual(
				(listed.enablements ?? []).filter(
					(row) => row.triggerName === emailTopic,
				),
				[],
			)
		} finally {
			await server?.close()
			await kody?.close()
			await auth.closeMock?.()
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
			await rm(root, { recursive: true, force: true, maxRetries: 10 })
			await rm(cache, { recursive: true, force: true, maxRetries: 10 })
		}
	},
)
