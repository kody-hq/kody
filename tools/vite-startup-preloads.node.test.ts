import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'vite'
import { expect, test } from 'vitest'
import { clientStartupPreloads } from './vite-startup-preloads.ts'

test('Vite drops only startup JS, preserves lazy JS and CSS, and hashes the filtered code', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'kody-startup-js-'))
	try {
		for (const [name, source] of Object.entries({
			'host.js': "export const load = () => import('./lazy.js')",
			'common.js': 'export const shared = window.name',
			'lazy.js':
				"import {shared} from './common.js'; import {needed} from './needed.js'; import './lazy.css'; export const read=()=>needed+shared",
			'needed.js': 'export const needed = location.href',
			'lazy.css': '.lazy{color:green}',
		}))
			await writeFile(path.join(root, name), source)
		async function fixture(enabled: boolean, startup: boolean) {
			const preloads = clientStartupPreloads()
			const entry = path.join(root, 'main.js')
			await writeFile(
				entry,
				(startup
					? "import {shared} from './common.js'; window.shared=shared;"
					: '') + "import {load} from './host.js'; window.load=load",
			)
			const result = await build({
				configFile: false,
				root,
				logLevel: 'silent',
				plugins: enabled ? [preloads] : [],
				build: {
					write: false,
					minify: false,
					rolldownOptions: {
						input: entry,
						output: {
							codeSplitting: {
								groups: ['host', 'common', 'needed'].map((name) => ({
									name,
									test: new RegExp('/' + name + '\\.js$'),
								})),
							},
						},
					},
				},
			})
			if (Array.isArray(result) || !('output' in result))
				throw Error('Expected one client bundle')
			const host = result.output.find(
				(output) => output.type === 'chunk' && output.name === 'host',
			)
			if (host?.type !== 'chunk') throw Error('Expected the startup host chunk')
			return host
		}
		const before = await fixture(false, true)
		const after = await fixture(true, true)
		const lazyCommon = await fixture(true, false)
		expect(before.code).toContain('assets/common-')
		expect(after.code).not.toContain('assets/common-')
		expect(after.code).toContain('assets/needed-')
		expect(after.code).toContain('assets/lazy-')
		expect(after.code).toContain('.css')
		expect(lazyCommon.code).toContain('assets/common-')
		expect(
			new Set([before.fileName, after.fileName, lazyCommon.fileName]),
		).toHaveLength(3)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})
