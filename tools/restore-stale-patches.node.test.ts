import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { create } from 'tar'
import { expect, test, vi } from 'vitest'
import { restoreStalePatches } from './restore-stale-patches.ts'

test.each([
	{ lineEnding: 'LF', eol: '\n' },
	{ lineEnding: 'CRLF', eol: '\r\n' },
])(
	'restores only stale patched packages with $lineEnding patches and preserves nested installs',
	async ({ eol }) => {
		const root = await mkdtemp(path.join(os.tmpdir(), 'restore-stale-patches-'))
		try {
			const name = '@example/dependency'
			const version = '1.0.0'
			const source = path.join(root, 'package')
			const archive = path.join(root, 'dependency.tgz')
			const installPath = `node_modules/${name}`
			const installed = path.join(root, installPath)
			const installedFile = path.join(installed, 'index.js')
			const fileContents = (state: string) => `before\n${state}\nafter\n`
			await mkdir(source)
			await writeFile(
				path.join(source, 'package.json'),
				JSON.stringify({ name, version }),
			)
			await writeFile(path.join(source, 'index.js'), fileContents('pristine'))
			await create({ cwd: root, file: archive, gzip: true }, ['package'])
			await mkdir(path.dirname(installed), { recursive: true })
			await cp(source, installed, { recursive: true })
			await mkdir(path.join(root, 'patches'))
			await writeFile(
				path.join(root, 'patches', '@example+dependency+1.0.0.patch'),
				[
					`diff --git a/${installPath}/index.js b/${installPath}/index.js`,
					`--- a/${installPath}/index.js`,
					`+++ b/${installPath}/index.js`,
					'@@ -1,3 +1,3 @@',
					' before',
					'-pristine',
					'+current',
					' after',
					'',
				].join(eol),
			)
			const resolved = 'https://example.com/dependency.tgz'
			const integrity = `sha512-${createHash('sha512')
				.update(await readFile(archive))
				.digest('base64')}`
			const lockPath = path.join(root, 'package-lock.json')
			await writeFile(
				lockPath,
				JSON.stringify({
					packages: { [installPath]: { version, resolved, integrity } },
				}),
			)
			const pack = vi.fn(async () => archive)

			await restoreStalePatches(root, pack)
			await writeFile(installedFile, fileContents('current'))
			await restoreStalePatches(root, pack)
			expect(pack).not.toHaveBeenCalled()
			expect(await readFile(installedFile, 'utf8')).toBe(
				fileContents('current'),
			)

			await writeFile(installedFile, fileContents('stale'))
			await writeFile(path.join(installed, 'old-extra-file'), '')
			const nested = path.join(installed, 'node_modules', 'nested')
			await mkdir(nested, { recursive: true })
			await writeFile(path.join(nested, 'index.js'), 'nested')
			await restoreStalePatches(root, pack)
			expect(pack).toHaveBeenCalledExactlyOnceWith(resolved, expect.any(String))
			expect(await readFile(installedFile, 'utf8')).toBe(
				fileContents('pristine'),
			)
			expect(await readFile(path.join(nested, 'index.js'), 'utf8')).toBe(
				'nested',
			)
			await expect(
				readFile(path.join(installed, 'old-extra-file')),
			).rejects.toMatchObject({ code: 'ENOENT' })
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	},
)
