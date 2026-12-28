import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { ensureGuideCatalogModules } from './build-guide-catalog-modules.ts'

test('a partial guide rebuild cannot pair a body with another guide’s visibility', async () => {
	const outputDir = await mkdtemp(path.join(tmpdir(), 'guide-rebuild-'))
	try {
		await ensureGuideCatalogModules({ outputDir })
		await writeFile(
			path.join(outputDir, 'guide-metadata.mjs'),
			'export const guideMetadata = []\nexport const guideCatalogRevision = "stale"\n',
		)
		const url = pathToFileURL(path.join(outputDir, 'guide-catalog.mjs'))
		await expect(import(url.href)).rejects.toThrow(
			'Guide catalog revision mismatch',
		)
	} finally {
		await rm(outputDir, { recursive: true, force: true })
	}
})
