import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	packageIdMatchesLocalPackage,
	resolveLocalPackageBinding,
} from '../src/local-package-run.js'

test('uses the whole local package identity when matching imports', () => {
	for (const [specifier, kodyId, packageName, expected] of [
		['kody:@someone/pkg/export', 'pkg', '@someone/pkg', true],
		['kody:@other/pkg/export', 'pkg', '@someone/pkg', false],
		['kody:pkg/export', 'pkg', undefined, true],
		['kody:@someone/pkg/export', 'pkg', undefined, false],
		['kody:@someone/pkg/export', '@someone/pkg', undefined, true],
	] as const) {
		assert.equal(
			packageIdMatchesLocalPackage({ specifier, kodyId, packageName }),
			expected,
			specifier,
		)
	}
})

test('resolveLocalPackageBinding ignores dependency bindings that share a leaf', async () => {
	const root = mkdtempSync(join(tmpdir(), 'kody-binding-match-'))
	try {
		mkdirSync(root, { recursive: true })
		writeFileSync(
			join(root, 'package.json'),
			JSON.stringify({
				name: '@someone/pkg',
				type: 'module',
				kody: { id: 'pkg' },
			}),
		)
		const bound = await resolveLocalPackageBinding({
			graph: {
				modules: [],
				imports: [],
				packageBindings: {
					'self-uuid': 'kpb1.self.sig',
					'dep-uuid': 'kpb1.dep.sig',
				},
				packageIdsByImport: {
					'kody:@someone/pkg/export': 'self-uuid',
					'kody:@other/pkg/util': 'dep-uuid',
				},
			},
			kodyId: 'pkg',
			packageRoot: root,
			apiUrl: 'https://api.kody.codes',
			token: 'kody_tok_test',
		})
		assert.deepEqual(bound, {
			packageId: 'self-uuid',
			packageBinding: 'kpb1.self.sig',
		})

		const onlyDep = await resolveLocalPackageBinding({
			graph: {
				modules: [],
				imports: [],
				packageBindings: { 'dep-uuid': 'kpb1.dep.sig' },
				packageIdsByImport: { 'kody:@other/pkg/util': 'dep-uuid' },
			},
			kodyId: 'pkg',
			packageRoot: root,
			apiUrl: 'https://api.kody.codes',
			token: 'kody_tok_test',
			listClient: {
				apiUrl: 'https://api.kody.codes',
				token: 'kody_tok_test',
				fetchFn: async () =>
					new Response(JSON.stringify({ packages: [] }), {
						status: 200,
						headers: { 'content-type': 'application/json' },
					}),
			},
		})
		assert.equal(onlyDep, null)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})

test('a production local file with only relative imports gets its published package binding', async () => {
	const root = mkdtempSync(join(tmpdir(), 'kody-binding-self-'))
	try {
		writeFileSync(
			join(root, 'package.json'),
			JSON.stringify({
				name: '@someone/pkg',
				exports: { './run': './index.ts' },
				kody: { id: 'pkg' },
			}),
		)
		const specifier = 'kody:@someone/pkg/run'
		const bound = await resolveLocalPackageBinding({
			graph: { modules: [], imports: [] },
			kodyId: 'pkg',
			packageRoot: root,
			probePublishedSelf: true,
			apiUrl: 'https://api.kody.codes',
			token: 'kody_tok_test',
			listClient: {
				apiUrl: 'https://api.kody.codes',
				token: 'kody_tok_test',
				fetchFn: async (_url, init) => {
					assert.deepEqual(JSON.parse(String(init?.body)).imports, [specifier])
					return Response.json({
						modules: [{ name: specifier, esModule: 'export default null' }],
						packageBindings: { 'self-uuid': 'kpb1.self.sig' },
						packageIdsByImport: { [specifier]: 'self-uuid' },
					})
				},
			},
		})
		assert.deepEqual(bound, {
			packageId: 'self-uuid',
			packageBinding: 'kpb1.self.sig',
		})
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})
