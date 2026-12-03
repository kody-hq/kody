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
