import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import {
	findUnappliedPatches,
	formatUnappliedPatchesError,
} from './check-installed-lockfile.ts'

test('install:check names patch-package patches missing from the installed tree', async () => {
	const patchesDir = await mkdtemp(path.join(os.tmpdir(), 'kody-patches-'))
	try {
		for (const name of ['b+1.0.0.patch', 'a+1.0.0.patch', 'README.md']) {
			await writeFile(path.join(patchesDir, name), '')
		}
		const unapplied = await findUnappliedPatches(
			patchesDir,
			async (patchPath) => path.basename(patchPath) === 'a+1.0.0.patch',
		)
		expect(unapplied).toEqual(['b+1.0.0.patch'])
		expect(formatUnappliedPatchesError(unapplied)).toBe(
			'Installed dependencies are missing patch-package patches: b+1.0.0.patch. Run `npx patch-package` (or `npm ci`).',
		)
		await expect(
			findUnappliedPatches(path.join(patchesDir, 'missing')),
		).resolves.toEqual([])
	} finally {
		await rm(patchesDir, { recursive: true, force: true })
	}
})
