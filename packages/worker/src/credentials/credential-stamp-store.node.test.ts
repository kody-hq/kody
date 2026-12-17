import type * as PublishedRuntimeArtifactsModule from '#worker/package-runtime/published-runtime-artifacts.ts'
import type * as PackageImportResolutionModule from '#worker/package-runtime/package-import-resolution.ts'
import type * as EntitySourcesModule from '#worker/repo/entity-sources.ts'
import { expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { storePublishedCredentialStamp } from './credential-stamp-store.ts'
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
					ZETA: { kind: 'oauth', description: 'Read calendars.' },
					API_KEY: { kind: 'secret', description: 'API key.' },
				},
			},
		}),
		'src/index.ts': [
			"import { credential } from 'kody:runtime'",
			'export default async function run() { return credential("UNDECLARED") }',
		].join('\n'),
	}
	const result = await storePublishedCredentialStamp({
		env: { APP_DB: {} } as Env,
		source: packageSource(),
		publishedCommit: 'commit-1',
		files,
	})
	expect(result).not.toBeNull()
	expect(result?.keys).toEqual(['API_KEY', 'ZETA'])
	expect(result?.stampHash).toMatch(/^[0-9a-f]{64}$/)
	expect(result?.depStamps).toEqual([])
	expect(mockModule.writePublishedCredentialStamp).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'src-1',
			publishedCommit: 'commit-1',
			stamp: expect.objectContaining({ keys: ['API_KEY', 'ZETA'] }),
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

test('storePublishedCredentialStamp seals a package with no credential declarations', async () => {
	mockModule.writePublishedCredentialStamp.mockClear()
	const result = await storePublishedCredentialStamp({
		env: { APP_DB: {} } as Env,
		source: packageSource(),
		publishedCommit: 'commit-empty',
		files: {
			'package.json': JSON.stringify({
				name: '@owner/example',
				kody: { id: 'example', description: 'A package without credentials.' },
			}),
		},
	})
	expect(result?.keys).toEqual([])
	expect(mockModule.writePublishedCredentialStamp).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'src-1',
			publishedCommit: 'commit-empty',
			stamp: expect.objectContaining({ keys: [] }),
		}),
	)
})

test('storePublishedCredentialStamp accepts retired app fields only for published restamps', async () => {
	mockModule.writePublishedCredentialStamp.mockClear()
	const input = {
		env: { APP_DB: {} } as Env,
		source: packageSource(),
		publishedCommit: 'commit-legacy-app',
		files: {
			'package.json': JSON.stringify({
				name: '@owner/example',
				kody: {
					id: 'example',
					description: 'A legacy app.',
					app: { entry: './app.ts', runtime: 'remix' },
					credentials: { api: { kind: 'secret', description: 'API key.' } },
				},
			}),
		},
	}
	await expect(storePublishedCredentialStamp(input)).rejects.toThrow(
		'kody.app.runtime',
	)
	expect(mockModule.writePublishedCredentialStamp).not.toHaveBeenCalled()
	await storePublishedCredentialStamp({ ...input, manifestMode: 'published' })
	expect(mockModule.writePublishedCredentialStamp).toHaveBeenCalledWith(
		expect.objectContaining({
			publishedCommit: 'commit-legacy-app',
			stamp: expect.objectContaining({ keys: ['api'] }),
		}),
	)
})

test('storePublishedCredentialStamp refuses a declaration with no description', async () => {
	mockModule.writePublishedCredentialStamp.mockClear()
	await expect(
		storePublishedCredentialStamp({
			env: { APP_DB: {} } as Env,
			source: packageSource(),
			publishedCommit: 'commit-invalid',
			files: {
				'package.json': JSON.stringify({
					name: '@owner/example',
					kody: {
						id: 'example',
						description: 'An example package.',
						credentials: { api: { kind: 'secret' } },
					},
				}),
			},
		}),
	).rejects.toThrow('kody.credentials.api.description')
	expect(mockModule.writePublishedCredentialStamp).not.toHaveBeenCalled()
})
