import { expect, test } from 'vitest'
import {
	findPackageStorageMatchesInSource,
	sourceFilesPackageStorageAccess,
} from './package-storage-use.ts'

test('detects executable storage access and fails closed on broken modules', async () => {
	for (const [files, expected] of [
		// real packageStorage and storageQuery calls still count
		[
			{
				'src/index.ts':
					'import { packageStorage } from "kody:runtime"\nawait packageStorage().get("x")',
			},
			true,
		],
		[
			{ 'src/index.ts': 'await kody.storageQuery({ storage_id: id, sql })' },
			true,
		],
		[
			{
				'src/index.ts': "const op = 'storage' + 'Query'\nawait kody?.[op]({})",
			},
			true,
		],
		// bracket-key dynamic access still counts even though the name is quoted
		[{ 'src/index.ts': 'await runtime["packageStorage"]().get("x")' }, true],
		[{ 'src/index.ts': "await runtime['storageExport']({})" }, true],
		// string and template prose does not count, including generated asset blobs
		[
			{
				'app/assets.generated.ts':
					'export const assets = { "index.html": { text: `<pre>import { packageStorage } from "kody:runtime"</pre>` } }',
			},
			false,
		],
		[
			{
				'src/slides.ts':
					'const demo = "await packageStorage().get(\\"sinceId\\")"\nexport const html = demo',
			},
			false,
		],
		[
			{ 'src/doc.ts': 'export const tip = `use storageQuery carefully`' },
			false,
		],
		[
			{
				'app/game.ts': "localStorage.setItem('hi', '1')",
				'types/runtime.d.ts':
					'export declare function packageStorage(): unknown',
				'README.md': 'Uses packageStorage() for nothing.',
			},
			false,
		],
		// template literal expressions still count; surrounding text does not
		[
			{ 'src/x.ts': 'const a = `hello ${packageStorage().get("x")} world`' },
			true,
		],
		[{ 'src/x.ts': 'const a = `hello packageStorage() world`' }, false],
		// regex literals and JSX text do not swallow later packageStorage calls
		[
			{
				'src/x.ts':
					'const cleaned = input.replace(/"/g, "")\nawait packageStorage().get("x")',
			},
			true,
		],
		[{ 'src/x.ts': "const re = /'/g\nawait packageStorage().get('x')" }, true],
		[
			{
				'src/Ui.tsx':
					'export function Tip() { return <p>Don\'t refresh</p> }\nexport async function load() { return packageStorage().get("x") }',
			},
			true,
		],
		// bracket keys inside string prose do not count; code bracket keys do
		[
			{
				'app/assets.generated.ts':
					'export const tip = `see runtime["packageStorage"] in docs`',
			},
			false,
		],
		[
			{ 'src/broken.ts': 'const x = {\nawait packageStorage().get("x")\n' },
			true,
		],
	] as const) {
		expect
			.soft(
				(await sourceFilesPackageStorageAccess(files)) !== null,
				JSON.stringify(files),
			)
			.toBe(expected)
	}
})

test('matches report file and line for code identifiers', async () => {
	const source = [
		'import { createAuthenticatedFetch } from "kody:runtime"',
		'export async function main() {',
		'\tconst store = packageStorage()',
		'\treturn store',
		'}',
	].join('\n')
	const matches = await findPackageStorageMatchesInSource(
		'app/router.ts',
		source,
	)
	expect(matches).toEqual([
		expect.objectContaining({
			path: 'app/router.ts',
			line: 3,
			pattern: 'packageStorage',
		}),
	])
})
