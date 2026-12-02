import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { writeRuntimeStartupCheckConfig } from './local-runtime-dry-run-config.ts'

test('the startup check snapshot resolves main and relative aliases from the source config directory', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'kody-startup-snapshot-'))
	try {
		const sourceDir = path.join(root, 'packages', 'runtime-worker')
		const outputDir = path.join(root, 'snapshot')
		await mkdir(sourceDir, { recursive: true })
		await mkdir(outputDir)
		const runtimeConfigPath = path.join(sourceDir, 'wrangler.jsonc')
		await writeFile(
			runtimeConfigPath,
			JSON.stringify({
				main: '../worker/src/runtime-entry.ts',
				alias: {
					relative: '../../node_modules/relative/dist/index.esm.js',
					bare: 'some-package/esm',
				},
				env: { production: {} },
			}),
		)

		const outputPath = await writeRuntimeStartupCheckConfig({
			runtimeConfigPath,
			envName: 'production',
			outputDir,
		})
		const snapshot = JSON.parse(await readFile(outputPath, 'utf8'))

		expect(snapshot.main).toBe(
			path.join(root, 'packages/worker/src/runtime-entry.ts'),
		)
		expect(snapshot.alias).toEqual({
			relative: path.join(root, 'node_modules/relative/dist/index.esm.js'),
			bare: 'some-package/esm',
		})
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})
