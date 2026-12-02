import { expect, test } from 'vitest'
import {
	findPackageStorageMatchesInSource,
	sourceFilesPackageStorageAccess,
} from './package-storage-use.ts'

const readOnlyApp =
	"import { readOnlyPackageStorage } from 'kody:runtime'\n" +
	"export const rows = () => readOnlyPackageStorage().sql('select 1')"

test('an app that only uses readOnlyPackageStorage() proves read-only storage', async () => {
	expect(
		await sourceFilesPackageStorageAccess({ 'src/app.ts': readOnlyApp }),
	).toBe('read')
	expect(
		await sourceFilesPackageStorageAccess({
			'src/app.ts': 'await runtime["readOnlyPackageStorage"]().get("x")',
		}),
	).toBe('read')
})

test('regular, mixed, and unprovable storage use stays read and write', async () => {
	const cases: Array<Record<string, string>> = [
		{
			'src/app.ts':
				"import { packageStorage } from 'kody:runtime'\nawait packageStorage().set('k', 1)",
		},
		{
			'src/app.ts': readOnlyApp,
			'src/write.ts':
				"import { packageStorage } from 'kody:runtime'\nexport const w = () => packageStorage()",
		},
		{
			'src/app.ts':
				"import { readOnlyPackageStorage as packageStorage } from 'kody:runtime'\npackageStorage()",
		},
		{ 'src/app.ts': `${readOnlyApp}\nawait kody.storageQuery({ sql })` },
		{ 'src/app.ts': `${readOnlyApp}\nawait kody.storageExport({})` },
		{ 'src/app.ts': `${readOnlyApp}\nawait kody[name]({})` },
		{ 'src/app.ts': `${readOnlyApp}\nawait runtime['packageStorage']()` },
		{ 'src/app.ts': `${readOnlyApp}\nconst broken = (` },
	]
	for (const files of cases) {
		expect({
			files,
			access: await sourceFilesPackageStorageAccess(files),
		}).toEqual({ files, access: 'write' })
	}
})

test('no storage use reads as null, and prose does not count', async () => {
	expect(
		await sourceFilesPackageStorageAccess({
			'src/app.ts':
				'const text = "readOnlyPackageStorage() and packageStorage()"',
		}),
	).toBeNull()
})

test('a parse failure marks a read-only match as write', async () => {
	const matches = await findPackageStorageMatchesInSource(
		'src/app.ts',
		'readOnlyPackageStorage().get("x")\nconst broken = (',
	)
	expect(matches.map((match) => match.access)).toEqual(['write'])
	const parsed = await findPackageStorageMatchesInSource(
		'src/app.ts',
		'readOnlyPackageStorage().get("x")',
	)
	expect(parsed).toEqual([
		expect.objectContaining({
			pattern: 'readOnlyPackageStorage',
			access: 'read',
		}),
	])
})
