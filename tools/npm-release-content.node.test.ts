import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { create } from 'tar'
import { expect, test } from 'vitest'
import { hasChangedPackageContents } from './npm-release-content.ts'

test('skips a tarball differing only in version and build stamps', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'release-content-'))
	try {
		await mkdir(join(dir, 'dist'))
		async function pack(version: string, content: string, sourceMap: string) {
			const file = join(dir, `${version}.tgz`)
			await Promise.all([
				writeFile(
					join(dir, 'package.json'),
					JSON.stringify({
						name: 'fixture',
						version,
						kodyBuiltAt: `stamp-${version}`,
					}),
				),
				writeFile(
					join(dir, 'dist', 'manifest.json'),
					JSON.stringify({
						sourceSha: version,
						workers: ['origin'],
					}),
				),
				writeFile(join(dir, 'dist', 'index.js'), content),
				writeFile(join(dir, 'dist', 'index.js.map'), sourceMap),
			])
			await create({ cwd: dir, file, gzip: true, prefix: 'package' }, [
				'package.json',
				'dist',
			])
			return file
		}
		const published = await readFile(await pack('1.0.0', 'one', 'old map'))
		const metadata = {
			tarball: 'https://registry.example/fixture.tgz',
			integrity: `sha512-${createHash('sha512').update(published).digest('base64')}`,
		}
		const fetchTarball = async () => new Response(new Uint8Array(published))
		expect(
			await hasChangedPackageContents(
				await pack('1.0.1', 'one', 'old map'),
				metadata,
				false,
				fetchTarball,
			),
		).toBe(false)
		expect(
			await hasChangedPackageContents(
				await pack('1.0.2', 'one', 'new map'),
				metadata,
				true,
				fetchTarball,
			),
		).toBe(false)
		expect(
			await hasChangedPackageContents(
				await pack('1.0.3', 'two', 'old map'),
				metadata,
				false,
				fetchTarball,
			),
		).toBe(true)
		await expect(
			hasChangedPackageContents(
				await pack('1.0.4', 'one', 'old map'),
				{ ...metadata, integrity: 'sha512-incorrect' },
				false,
				fetchTarball,
			),
		).rejects.toThrow('failed integrity verification')
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('rejects duplicate or oversized metadata and checks the full compressed stream', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'release-content-'))
	try {
		const file = join(dir, 'fixture.tgz')
		const manifest = join(dir, 'package.json')
		await writeFile(manifest, '{"name":"fixture"}')
		const pack = (files: Array<string>) =>
			create({ cwd: dir, file, gzip: true, prefix: 'package' }, files)
		await pack(['package.json'])
		const published = await readFile(file)
		const metadata = {
			tarball: 'https://registry.example/fixture.tgz',
			integrity:
				'sha512-' + createHash('sha512').update(published).digest('base64'),
		}
		const fetchTarball = async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						for (let offset = 0; offset < published.length; offset += 7)
							controller.enqueue(published.subarray(offset, offset + 7))
						controller.close()
					},
				}),
			)
		expect(
			await hasChangedPackageContents(file, metadata, false, fetchTarball),
		).toBe(false)
		await pack(['package.json', 'package.json'])
		await expect(
			hasChangedPackageContents(file, metadata, false, fetchTarball),
		).rejects.toThrow('Duplicate npm tar entry')
		await writeFile(
			manifest,
			JSON.stringify({ description: 'A'.repeat(1024 * 1024) }),
		)
		await pack(['package.json'])
		await expect(
			hasChangedPackageContents(file, metadata, false, fetchTarball),
		).rejects.toThrow(/metadata file|compression ratio/i)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})
