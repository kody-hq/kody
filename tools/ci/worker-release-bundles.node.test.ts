import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import {
	readReleaseBundles,
	recordReleaseBundles,
	releaseVersionMatches,
	stageReleaseConfig,
} from './worker-release-bundles.ts'

test('rejects wrong trees, changed deployable files, and missing Worker entries', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'worker-release-'))
	try {
		const entries = [
			'platform/platform-worker.js',
			'runtime/runtime-worker.js',
			'compute/app-compute-worker.js',
			'front/package-app-front.js',
			'origin/server/index.js',
			'origin/client/assets/client.js',
		]
		for (const entry of entries) {
			const file = path.join(root, entry)
			await mkdir(path.dirname(file), { recursive: true })
			await writeFile(file, 'export default {}')
		}
		await recordReleaseBundles(root, 'tested-tree')
		await writeFile(
			path.join(
				root,
				'origin/server/release.kody-pr-42-rehearsal-gate.wrangler.json',
			),
			'{}',
		)
		await expect(
			readReleaseBundles(root, 'tested-tree'),
		).resolves.toMatchObject({
			tree: 'tested-tree',
		})
		await expect(readReleaseBundles(root, 'another-tree')).rejects.toThrow(
			'not built from the tested tree',
		)
		await writeFile(
			path.join(root, 'origin/client/assets/client.js'),
			'changed',
		)
		await expect(readReleaseBundles(root, 'tested-tree')).rejects.toThrow(
			'Worker artifact hash mismatch: origin',
		)
		await rm(path.join(root, 'runtime/runtime-worker.js'))
		await expect(recordReleaseBundles(root, 'tested-tree')).rejects.toThrow(
			'Worker artifact hash mismatch: runtime',
		)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})

test('skips only the matching live release and never skips staged secret changes', () => {
	const live = { message: 'expected', hasUndeployedVersion: false }
	expect(releaseVersionMatches(live, 'expected')).toBe(true)
	expect(releaseVersionMatches(live, 'different')).toBe(false)
	expect(
		releaseVersionMatches({ ...live, hasUndeployedVersion: true }, 'expected'),
	).toBe(false)
})

test('stages bundled modules and assets with the target environment bindings', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'worker-release-'))
	try {
		await mkdir(path.join(root, 'origin/server'), { recursive: true })
		const generatedPath = path.join(root, 'generated.json')
		await writeFile(
			generatedPath,
			JSON.stringify({
				main: 'unbundled.ts',
				build: { command: 'not run' },
				env: {
					production: {
						services: [{ binding: 'RUNTIME', service: 'kody-runtime' }],
						assets: { directory: '../../dist/client', binding: 'ASSETS' },
					},
				},
			}),
		)
		const configPath = await stageReleaseConfig({
			root,
			worker: 'origin',
			generatedPath,
			buildTree: 'tested-tree',
			envName: 'production',
		})
		const config: unknown = JSON.parse(await readFile(configPath, 'utf8'))
		expect(config).toMatchObject({
			main: 'index.js',
			no_bundle: true,
			services: [{ binding: 'RUNTIME', service: 'kody-runtime' }],
			assets: { directory: '../client', binding: 'ASSETS' },
			vars: { APP_BUILD_SHA: 'tested-tree' },
		})
		expect(config).not.toHaveProperty('build')
		expect(config).not.toHaveProperty('env')
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})
