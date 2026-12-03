import { expect, test } from 'vitest'
import {
	formatLargestNonRuntimePaths,
	formatPublishSizeHints,
	largestNonRuntimePaths,
	publishSizeHints,
} from './publish-size-hints.ts'

test('largestNonRuntimePaths lists the biggest files runtime code does not import', () => {
	const files = {
		'README.md': '# repo\n',
		'pkg/package.json': JSON.stringify({
			name: '@example/demo',
			exports: { '.': './src/index.ts' },
			kody: { jobs: { nightly: { entry: './src/job.ts' } } },
		}),
		'pkg/.kodyignore': 'ignored/\n',
		'pkg/src/index.ts': [
			"import { helper } from './lib/helper.js'",
			"export * from './lib/reexported'",
			"const lazy = () => import('./lib/lazy.ts')",
			'export default async () => helper(lazy)',
		].join('\n'),
		'pkg/src/job.ts': 'export default async () => null',
		'pkg/src/lib/helper.ts': 'export const helper = (value: unknown) => value',
		'pkg/src/lib/reexported/index.ts': 'export const reexported = 1',
		'pkg/src/lib/lazy.ts': 'export default 1',
		'pkg/tools/generate.ts': 'x'.repeat(4096),
		'pkg/fixtures/sample.json': 'y'.repeat(2048),
		'pkg/ignored/huge.ts': 'z'.repeat(8192),
		'pkg/assets/icon.png': '\u00ff'.repeat(1024),
	}

	expect(largestNonRuntimePaths({ files, sourceRoot: '/pkg/' })).toEqual([
		{ path: 'tools/generate.ts', bytes: 4096 },
		{ path: 'fixtures/sample.json', bytes: 2048 },
		{ path: 'assets/icon.png', bytes: 1024 },
	])
	expect(
		largestNonRuntimePaths({ files, sourceRoot: 'pkg', limit: 1 }),
	).toEqual([{ path: 'tools/generate.ts', bytes: 4096 }])
})

test('formatLargestNonRuntimePaths names the files and .kodyignore', () => {
	expect(formatLargestNonRuntimePaths([])).toBe('')
	const message = formatLargestNonRuntimePaths([
		{ path: 'tools/generate.ts', bytes: 3 * 1024 * 1024 },
		{ path: 'fixtures/sample.json', bytes: 2048 },
	])
	expect(message).toContain('`tools/generate.ts` (3.0 MiB)')
	expect(message).toContain('`fixtures/sample.json` (2 KiB)')
	expect(message).toContain('`.kodyignore`')
})

test('limit hints never recommend ignoring the declared app assets', () => {
	const hints = publishSizeHints({
		sourceRoot: 'pkg',
		files: {
			'pkg/package.json': JSON.stringify({
				kody: {
					app: {
						entry: './app.ts',
						assets: { directory: './assets/', immutable: ['./assets'] },
					},
				},
			}),
			'pkg/app.ts': 'export default {}',
			'pkg/assets/assets/entry.client-hash.js': 'x'.repeat(100_000),
			'pkg/assets-old/generate.ts': 'x'.repeat(60_000),
		},
	})
	const message = formatPublishSizeHints(hints, 'credentials')
	expect(message).toContain('`assets-old/generate.ts`')
	expect(message).toContain('`.kodyignore`')
	expect(message).not.toContain('`assets`')
	expect(message).not.toContain('entry.client-hash.js')
})

test('largestNonRuntimePaths never suggests ignoring the docs publish requires', () => {
	const files = {
		'package.json': JSON.stringify({
			name: '@example/docs',
			exports: { '.': './src/index.ts' },
		}),
		'src/index.ts': 'export default async () => null',
		'README.md': 'r'.repeat(9000),
		'AGENTS.md': 'a'.repeat(8000),
		'docs/guide.md': 'g'.repeat(3000),
	}

	expect(largestNonRuntimePaths({ files })).toEqual([
		{ path: 'docs/guide.md', bytes: 3000 },
	])
})

test('publishSizeHints names the runtime inputs and npm dependencies, not tiny configs', () => {
	const files = {
		'package.json': JSON.stringify({
			name: '@example/big',
			exports: { '.': './src/index.ts' },
			dependencies: { zod: '^3.0.0', effect: '^3.0.0' },
		}),
		'tsconfig.json': '{"compilerOptions":{}}',
		'src/index.ts': "import { a } from './a.ts'\nexport default a",
		'src/a.ts': 'a'.repeat(60 * 1024),
		'scripts/seed.ts': 's'.repeat(40 * 1024),
	}
	const hints = publishSizeHints({ files })
	expect(hints.runtime).toMatchObject({ fileCount: 2 })
	expect(hints.runtime.largest[0]).toEqual({
		path: 'src/a.ts',
		bytes: 60 * 1024,
	})
	expect(hints.npmDependencies).toEqual(['zod', 'effect'])
	expect(hints.ignorable).toEqual([
		{ path: 'scripts/seed.ts', bytes: 40 * 1024 },
	])
	const message = formatPublishSizeHints(hints)
	expect(message).toContain('`src/a.ts` (60 KiB)')
	expect(message).toContain('`zod`, `effect`')
	expect(message).not.toContain('tsconfig.json')
	expect(formatPublishSizeHints(null)).toBe('')
})

test('publishSizeHints follows an extensionless entry and can leave out type-only files', () => {
	const files = {
		'package.json': JSON.stringify({
			name: '@example/demo',
			exports: { '.': { types: './src/api.d.ts', default: './src/index' } },
			kody: { jobs: { types: { entry: './src/job.ts' } } },
		}),
		'src/api.d.ts': 'export type Api = string\n',
		'src/job.ts': 'export default async () => null\n',
		'src/index.ts': [
			"import type { Shape } from './shape.ts'",
			'import {',
			'\ttype Other,',
			'\tvalue,',
			"} from './value.ts'",
			"export type { Shape } from './shape.ts'",
			'export default (): Shape | Other => value',
		].join('\n'),
		'src/shape.ts': 'export type Shape = string\n',
		'src/value.ts': 'export type Other = number\nexport const value = 1\n',
	}

	expect(
		publishSizeHints({ files })
			.runtime.largest.map((hint) => hint.path)
			.sort(),
	).toEqual([
		'src/api.d.ts',
		'src/index.ts',
		'src/job.ts',
		'src/shape.ts',
		'src/value.ts',
	])
	expect(
		publishSizeHints({ files, runtimeOnly: true })
			.runtime.largest.map((hint) => hint.path)
			.sort(),
	).toEqual(['src/index.ts', 'src/job.ts', 'src/value.ts'])
})
