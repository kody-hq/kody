import { expect, test } from 'vitest'
import {
	getPackageAppArtifactName,
	getPackageAppEntryPath,
	getPrimaryPackageAppId,
	listPackageAppIds,
	listPackageAppManifests,
	listPackageMcpApps,
	parseAuthoredPackageJson,
	resolvePackageAppId,
	selectPackageApp,
} from './manifest.ts'

function parse(app: unknown) {
	return parseAuthoredPackageJson({
		content: JSON.stringify({
			name: '@example/shop',
			exports: { '.': './index.ts' },
			kody: { id: 'shop', description: 'Test package', app },
		}),
		manifestPath: 'package.json',
	})
}

test('a single kody.app object is the implicit default app', () => {
	const manifest = parse({ entry: './src/server.ts' })
	expect(listPackageAppIds(manifest)).toEqual(['default'])
	expect(getPrimaryPackageAppId(manifest)).toBe('default')
	expect(getPackageAppArtifactName(manifest)).toBeNull()
	expect(getPackageAppEntryPath(manifest)).toBe('src/server.ts')
	expect(resolvePackageAppId(manifest, null)).toBe('default')
	expect(resolvePackageAppId(manifest, 'admin')).toBeNull()
})

test('a named hash declares one app per id, with default at the package URL', () => {
	const manifest = parse({
		default: { entry: './src/store.ts' },
		admin: { entry: './src/admin.ts', client: './src/admin-client.ts' },
	})
	expect(listPackageAppIds(manifest)).toEqual(['default', 'admin'])
	expect(getPrimaryPackageAppId(manifest)).toBe('default')
	expect(getPackageAppArtifactName(manifest)).toBeNull()

	const admin = selectPackageApp(manifest, 'admin')
	expect(admin && getPackageAppEntryPath(admin)).toBe('src/admin.ts')
	expect(admin && getPackageAppArtifactName(admin)).toBe('admin')
	expect(selectPackageApp(manifest, 'missing')).toBeNull()
	expect(
		listPackageAppManifests(manifest).map(({ appId, manifest: app }) => [
			appId,
			getPackageAppEntryPath(app),
		]),
	).toEqual([
		['default', 'src/store.ts'],
		['admin', 'src/admin.ts'],
	])
})

test('an app named default is primary wherever it is declared', () => {
	const manifest = parse({
		admin: { entry: './src/admin.ts' },
		default: { entry: './src/server.ts' },
	})
	expect(listPackageAppIds(manifest)).toEqual(['default', 'admin'])
	expect(getPackageAppEntryPath(manifest)).toBe('src/server.ts')
})

test('mcp apps are client-only and separate from server apps', () => {
	const manifest = parse({
		default: { entry: './src/store.ts' },
		board: { type: 'mcp', client: './src/board.ts' },
	})
	expect(listPackageAppIds(manifest)).toEqual(['default'])
	expect(listPackageMcpApps(manifest).map(({ appId }) => appId)).toEqual([
		'board',
	])
	expect(resolvePackageAppId(manifest, 'board')).toBeNull()
	expect(() =>
		parse({ board: { type: 'mcp', entry: './src/board-server.ts' } }),
	).toThrow()
})

test('a named hash of server apps must name one default', () => {
	expect(() => parse({ admin: { entry: './src/admin.ts' } })).toThrow(
		/no "default" app/,
	)
})

test('a package of only mcp apps has no server app', () => {
	const manifest = parse({ board: { type: 'mcp', client: './src/board.ts' } })
	expect(listPackageAppIds(manifest)).toEqual([])
	expect(getPrimaryPackageAppId(manifest)).toBeNull()
})

test.each([['Admin'], ['my--app'], ['-x'], ['a'.repeat(33)]])(
	'app id %s is rejected',
	(appId) => {
		expect(() =>
			parse({
				default: { entry: './src/b.ts' },
				[appId]: { entry: './src/a.ts' },
			}),
		).toThrow(/app id|reserved/i)
	},
)

test('a reparsed manifest keeps its apps', () => {
	const manifest = parse({
		default: { entry: './src/store.ts' },
		admin: { entry: './src/admin.ts' },
	})
	const again = parseAuthoredPackageJson({
		content: JSON.stringify(manifest),
		manifestPath: 'package.json',
	})
	expect(listPackageAppIds(again)).toEqual(['default', 'admin'])
})
