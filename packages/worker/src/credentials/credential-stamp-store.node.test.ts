import type * as PublishedRuntimeArtifactsModule from '#worker/package-runtime/published-runtime-artifacts.ts'
import type * as PackageImportResolutionModule from '#worker/package-runtime/package-import-resolution.ts'
import type * as EntitySourcesModule from '#worker/repo/entity-sources.ts'
import { expect, test, vi } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { storePublishedCredentialStamp } from './credential-stamp-store.ts'
import { scanPublishedCredentialStampInIsolation } from '#worker/repo/checks.ts'
import {
	runIsolatedCredentialPhase,
	type IsolatedCheckPhaseRequest,
} from '#worker/repo/isolated-check-phases.ts'

const mockModule = vi.hoisted(() => ({
	writePublishedCredentialStamp: vi.fn(async () => undefined),
	readPublishedCredentialStamp: vi.fn(async () => null),
	resolveSavedPackageImport: vi.fn(async () => null),
	getEntitySourceById: vi.fn(async () => null),
}))

vi.mock(
	'#worker/package-runtime/published-runtime-artifacts.ts',
	async (importOriginal) => {
		const actual =
			await importOriginal<typeof PublishedRuntimeArtifactsModule>()
		return {
			...actual,
			writePublishedCredentialStamp: mockModule.writePublishedCredentialStamp,
			readPublishedCredentialStamp: mockModule.readPublishedCredentialStamp,
		}
	},
)

vi.mock(
	'#worker/package-runtime/package-import-resolution.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof PackageImportResolutionModule>()
		return {
			...actual,
			resolveSavedPackageImport: mockModule.resolveSavedPackageImport,
		}
	},
)

vi.mock('#worker/repo/entity-sources.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof EntitySourcesModule>()
	return {
		...actual,
		getEntitySourceById: mockModule.getEntitySourceById,
	}
})

function packageSource(
	overrides: Partial<EntitySourceRow> = {},
): EntitySourceRow {
	return {
		id: 'src-1',
		user_id: ownerIdFromStored('user-1'),
		repo_id: 'repo-1',
		entity_kind: 'package',
		entity_id: 'pkg-1',
		manifest_path: 'package.json',
		source_root: '',
		published_commit: 'commit-1',
		external_check_until: null,
		...overrides,
	} as EntitySourceRow
}

test('storePublishedCredentialStamp writes a sealed stamp with sorted keys', async () => {
	mockModule.writePublishedCredentialStamp.mockClear()
	const files = {
		'package.json': JSON.stringify({
			name: '@kody/demo',
			exports: { '.': './src/index.ts' },
			kody: {
				id: 'demo',
				description: 'Demo package for stamp store tests.',
				credentials: {
					API_KEY: { kind: 'secret', description: 'API key.' },
				},
			},
		}),
		'src/index.ts': [
			"import { credential } from 'kody:runtime'",
			'export default async function run() { return credential("API_KEY") }',
		].join('\n'),
	}
	const result = await storePublishedCredentialStamp({
		env: { APP_DB: {} } as Env,
		source: packageSource(),
		publishedCommit: 'commit-1',
		files,
	})
	expect(result).not.toBeNull()
	expect(result?.stamp.keys).toEqual(['API_KEY'])
	expect(result?.stamp.stampHash).toMatch(/^[0-9a-f]{64}$/)
	expect(result?.stamp.depStamps).toEqual([])
	expect(mockModule.writePublishedCredentialStamp).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'src-1',
			publishedCommit: 'commit-1',
			stamp: expect.objectContaining({ keys: ['API_KEY'] }),
		}),
	)
})

test('storePublishedCredentialStamp skips non-package sources', async () => {
	mockModule.writePublishedCredentialStamp.mockClear()
	const result = await storePublishedCredentialStamp({
		env: { APP_DB: {} } as Env,
		source: packageSource({ entity_kind: 'repo' }),
		publishedCommit: 'commit-1',
		files: { 'package.json': '{}' },
	})
	expect(result).toBeNull()
	expect(mockModule.writePublishedCredentialStamp).not.toHaveBeenCalled()
})

test.each([false, true])(
	'stores the same commit-bound stamp with isolated chunks (failed chunk: %s)',
	async (failChunk) => {
		const files = {
			'package.json': JSON.stringify({
				name: '@kody/demo',
				exports: { '.': './index.ts' },
				kody: {
					id: 'demo',
					description: 'Isolated stamp store test.',
					app: { entry: './index.ts', assets: './assets' },
				},
			}),
			'index.ts': [
				"import { credential } from 'kody:runtime'",
				"import { slot } from './names.ts'",
				"import './assets/imported.js'",
				'export default () => credential(slot)',
			].join('\n'),
			'names.ts': "export const slot = 'API_KEY'",
			// Dependency pinning reads static imports even in files outside the
			// credential module walk.
			'extra.txt': "export { default } from 'kody:@kody/dep'",
			'assets/unused.js':
				"import { credential } from 'kody:runtime'; credential('UNUSED')",
			'assets/imported.js':
				"import { credential } from 'kody:runtime'; credential('IMPORTED')",
			'assets/media.mp4': '\0'.repeat(5 * 1024 * 1024),
			'data/media.mp4': 'import '.repeat(1024),
			...Object.fromEntries(
				Array.from({ length: 4 }, (_, i) => [
					`generated-${i}.ts`,
					'export default [\n' +
						'({ key: 42, flag: true }),\n'.repeat(3000) +
						']',
				]),
			),
		}
		const { kv: staging, store: stagingStore } = createMemoryKvNamespace()
		const phases: Array<IsolatedCheckPhaseRequest['phase']> = []
		const env = {
			APP_DB: {},
			BUNDLE_ARTIFACTS_KV: staging,
			REPO_SESSION: {
				idFromName: (name: string) => name,
				get: () => ({
					async runIsolatedCheckPhase(request: IsolatedCheckPhaseRequest) {
						phases.push(request.phase)
						if (
							request.phase === 'bundle-chunk' ||
							request.phase === 'typecheck'
						) {
							throw new Error('Unexpected check phase')
						}
						if (failChunk && request.phase === 'credentials-chunk') {
							return { ok: false, message: 'Stamp chunk failed' }
						}
						const staged = await getStagedJson<{
							sourceFiles: Record<string, string>
						}>({ kv: staging, key: request.stagingKey })
						const stagedPaths = Object.keys(staged!.sourceFiles)
						expect(stagedPaths).not.toContain('assets/unused.js')
						expect(stagedPaths).not.toContain('assets/media.mp4')
						expect(stagedPaths).not.toContain('data/media.mp4')
						return await runIsolatedCredentialPhase(
							request,
							staged!.sourceFiles,
						)
					},
				}),
			},
		} as unknown as Env
		const input = {
			env,
			files,
			source: packageSource(),
			publishedCommit: 'commit-chunked',
		}
		const inline = failChunk ? null : await storePublishedCredentialStamp(input)
		mockModule.writePublishedCredentialStamp.mockClear()
		mockModule.resolveSavedPackageImport.mockClear()
		const result = storePublishedCredentialStamp({
			...input,
			scanInIsolation: scanPublishedCredentialStampInIsolation,
		})
		if (failChunk) {
			await expect(result).rejects.toThrow('Stamp chunk failed')
			expect(mockModule.writePublishedCredentialStamp).not.toHaveBeenCalled()
		} else {
			expect(inline?.stamp.keys).toEqual(['API_KEY', 'IMPORTED'])
			await expect(result).resolves.toEqual(inline)
			expect(mockModule.resolveSavedPackageImport).toHaveBeenCalledWith(
				expect.objectContaining({
					specifier: { packageName: '@kody/dep', exportName: '.' },
				}),
			)
			expect(mockModule.writePublishedCredentialStamp).toHaveBeenCalledWith(
				expect.objectContaining({
					publishedCommit: 'commit-chunked',
					stamp: inline!.stamp,
				}),
			)
		}
		expect(
			phases.filter((phase) => phase === 'credentials-chunk').length,
		).toBeGreaterThan(1)
		expect(stagingStore.size).toBe(0)
	},
)
