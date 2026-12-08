import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadPackageManifest } from '../src/package-manifest.js'

test('loadPackageManifest exposes the asset directory for both declaration forms', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-app-assets-'))
	t.after(() => rm(dir, { recursive: true, force: true }))
	await writeFile(join(dir, 'app.ts'), 'export default {}')
	for (const assets of [
		'./public',
		{ directory: './public', immutable: ['chunks'] },
	]) {
		await writeFile(
			join(dir, 'package.json'),
			JSON.stringify({
				name: '@local/asset-app',
				kody: { app: { entry: './app.ts', assets } },
			}),
		)
		assert.equal((await loadPackageManifest(dir)).app?.assets, './public')
	}
})
