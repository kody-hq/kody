import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import {
	readReleaseBundles,
	recordReleaseBundles,
} from './worker-release-bundles.ts'

test('rejects wrong trees, changed deployable files, and missing Worker entries', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'worker-release-'))
	try {
		const entries = [
			'platform/platform-worker.js',
			'runtime/runtime-worker.js',
			'origin/server/index.js',
			'origin/client/assets/client.js',
		]
		for (const entry of entries) {
			const file = path.join(root, entry)
			await mkdir(path.dirname(file), { recursive: true })
			await writeFile(file, 'export default {}')
		}
		await recordReleaseBundles(root, 'tested-tree')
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
