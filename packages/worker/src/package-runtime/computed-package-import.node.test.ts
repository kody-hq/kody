import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import {
	buildComputedPackageImportCallBundle,
	computedPackageImportCallEntryPath,
	resolveComputedPackageImportArtifact,
} from './computed-package-import.ts'

test('buildComputedPackageImportCallBundle wraps the importable main with a callable entry and grants the callee', () => {
	const bundle = buildComputedPackageImportCallBundle({
		specifier: 'kody:@kentcdodds/example/probe',
		artifact: {
			version: 1,
			kind: 'importable-module',
			artifactName: './probe',
			sourceId: 'source-1',
			publishedCommit: 'commit-1',
			entryPoint: 'src/probe.ts',
			mainModule: '.__kody_root__/.__kody_import_entry__.js',
			modules: {
				'.__kody_root__/.__kody_import_entry__.js':
					'export default async function probe() { return 1 }',
			},
			dependencies: [],
			dynamicDependencies: [],
			packageContext: {
				packageId: 'pkg-callee',
				kodyId: 'example',
				sourceId: 'source-1',
			},
			createdAt: new Date().toISOString(),
		},
	})

	expect(bundle.mainModule).toBe(computedPackageImportCallEntryPath)
	expect(bundle.modules[computedPackageImportCallEntryPath]).toContain(
		'__kodyComputedImportCall',
	)
	expect(bundle.modules[computedPackageImportCallEntryPath]).toContain(
		'.__kody_root__/.__kody_import_entry__.js',
	)
	expect(bundle.dependencies).toEqual([
		expect.objectContaining({
			packageId: 'pkg-callee',
			sourceId: 'source-1',
			publishedCommit: 'commit-1',
		}),
	])
})

test('resolveComputedPackageImportArtifact denies sealed ./secretProvider exports before source load', async () => {
	await expect(
		runEdge(
			resolveComputedPackageImportArtifact({
				env: {} as Env,
				baseUrl: 'https://kody.dev',
				userId: ownerIdFromStored('user-1'),
				specifier: 'kody:@kentcdodds/example/secretProvider',
			}),
		),
	).rejects.toThrow(
		'Sealed secret-provider exports can only run at the fetch boundary.',
	)
})
