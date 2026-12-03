import { execFileSync } from 'node:child_process'
import { expect, test } from 'vitest'

test('a large plain JavaScript credential chunk fits a 128 MiB old-space cap', () => {
	const entry = new URL('./isolated-check-phases.ts', import.meta.url)
	const parser = new URL('../module-source-parser-module.ts', import.meta.url)
	const output = execFileSync(
		process.execPath,
		[
			'--max-old-space-size=128',
			'--input-type=module',
			'--eval',
			`
				import { registerHooks } from 'node:module'
				registerHooks({
					resolve(specifier, context, next) {
						return next(
							specifier === './node_modules/.kody-generated/module-source-parser.mjs'
								? ${JSON.stringify(parser.href)}
								: specifier,
							context,
						)
					},
				})
				const { runIsolatedCredentialPhase } = await import(${JSON.stringify(entry.href)})
				const body = Array.from({ length: 13_000 }, (_, i) =>
					\`p=>((p.x+\${i})^(p.y*\${i + 1}))%19===3?'left-value-0123456789':'right-value-0123456789'\`
				).join(',')
				const source = 'import {credential} from "kody:runtime";const routes=['+body+'];export default {fetch(){credential("TEST_ROUTE");return routes[0]}}'
				const result = await runIsolatedCredentialPhase({
					phase: 'credentials-chunk',
					stagingKey: 'memory-test',
					userId: 'memory-test',
					chunk: {
						view: 'stamp',
						modulePaths: ['app.js'],
						serverPaths: ['app.js'],
						visit: [{ path: 'app.js', astNodes: 325_000, constants: [] }],
						fetchBodies: true,
					},
				}, { 'app.js': source, 'package.json': '{"name":"@example/memory"}' })
				console.log(JSON.stringify(result))
			`,
		],
		{ encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
	)
	expect(JSON.parse(output)).toMatchObject({
		ok: true,
		credentialChunkModules: [
			{ stamp: { keys: ['TEST_ROUTE'], moduleFailures: [] } },
		],
	})
}, 35_000)

test('package checks for a prebuilt app fit a 128 MiB old-space cap', () => {
	const checks = new URL('./checks.ts', import.meta.url)
	const publishWork = new URL('./publish-work.ts', import.meta.url)
	const stubs = new URL('../test-support/', import.meta.url)
	const output = execFileSync(
		process.execPath,
		[
			'--max-old-space-size=128',
			'--input-type=module',
			'--eval',
			`
				import { registerHooks } from 'node:module'
				registerHooks({
					resolve(specifier, context, next) {
						const stubs = {
							'cloudflare:workers': 'cloudflare-workers-stub.ts',
							'cloudflare:workflows': 'cloudflare-workflows-stub.ts',
							'@sentry/cloudflare': 'sentry-cloudflare-stub.ts',
						}
						const stub = stubs[specifier]
						return next(stub ? new URL(stub, ${JSON.stringify(stubs.href)}).href : specifier, context)
					},
				})
				const { runRepoChecks } = await import(${JSON.stringify(checks.href)})
				const { createPublishSnapshotCheckWorkspace } = await import(${JSON.stringify(publishWork.href)})
				const body = Array.from({ length: 13_000 }, (_, i) =>
					\`p=>((p.x+\${i})^(p.y*\${i + 1}))%19===3?'left-value-0123456789':'right-value-0123456789'\`
				).join(',')
				const files = {
					'package.json': JSON.stringify({
						name: '@example/memory',
						kody: { description: 'Prebuilt package checks.', app: { entry: './app.js', assets: './assets' } },
					}),
					'README.md': '# Prebuilt app',
					'AGENTS.md': '# Package instructions',
					'app.js': 'const routes=[' + body + '];export default {fetch(){return new Response(String(routes.length))}}',
					...Object.fromEntries(Array.from({ length: 100 }, (_, i) => [
						'assets/chunk-' + i + '.js',
						'export default [' + body.slice(0, body.indexOf(',', 24_000)) + ']',
					])),
				}
				const db = { prepare() { return {
					bind() { return this },
					async first() { return null },
					async all() { return { results: [] } },
				} } }
				const finished = new Error('package checks finished')
				const steps = []
				try {
					const result = await runRepoChecks({
						workspace: createPublishSnapshotCheckWorkspace(files),
						sourceRoot: '.',
						manifestPath: 'package.json',
						env: { APP_DB: db },
						baseUrl: 'https://example.test',
						userId: 'memory-test',
						sourceId: 'memory-test',
						async onStep(step) {
							steps.push(step)
							if (step === 'lint') throw finished
						},
					})
					throw new Error(JSON.stringify(result.results))
				} catch (error) {
					if (error !== finished) throw error
				}
				console.log(JSON.stringify(steps))
			`,
		],
		{ encoding: 'utf8', timeout: 40_000 },
	)
	expect(JSON.parse(output.trimEnd().split('\n').at(-1)!)).toEqual([
		'source-walk',
		'credentials',
		'package-checks',
		'lint',
	])
}, 45_000)
