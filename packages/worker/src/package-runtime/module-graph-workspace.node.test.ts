import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { resolveKodyDependenciesForEntryPoint } from './module-graph-workspace.ts'

function createLoadedPackage(input: {
	kodyId: string
	exports: Record<string, string>
	files: Record<string, string>
	capabilities?: Array<string>
}) {
	const ownerUserId = ownerIdFromStored('user-1')
	const name = `@kentcdodds/${input.kodyId}`
	const packageId = `pkg-${input.kodyId}-${ownerUserId}`
	const sourceId = `source-${input.kodyId}-${ownerUserId}`
	return {
		row: {
			id: packageId,
			userId: ownerUserId,
			name,
			kodyId: input.kodyId,
			description: `${input.kodyId} package`,
			tags: [],
			searchText: null,
			sourceId,
			hasApp: false,
			hasSkills: false,
			hidden: false,
			isPrivate: true,
			isInternetVisible: false,
			lockedAt: null,
			createdAt: '2026-09-30T00:00:00.000Z',
			updatedAt: '2026-09-30T00:00:00.000Z',
		},
		source: {
			id: sourceId,
			user_id: ownerUserId,
			entity_kind: 'package' as const,
			entity_id: packageId,
			repo_id: `repo-${sourceId}`,
			published_commit: `commit-${sourceId}`,
			indexed_commit: null,
			manifest_path: 'package.json',
			source_root: '/',
			last_external_check_at: null,
			external_check_until: null,
			created_at: '2026-09-30T00:00:00.000Z',
			updated_at: '2026-09-30T00:00:00.000Z',
		},
		manifest: parseAuthoredPackageJson({
			content: JSON.stringify({
				name,
				exports: input.exports,
				kody: {
					id: input.kodyId,
					description: `${input.kodyId} package`,
					...(input.capabilities ? { capabilities: input.capabilities } : {}),
				},
			}),
		}),
		files: input.files,
		prefix: `.__kody_packages__/${name}`,
	}
}

function resolveDependencies(input: {
	env?: Env
	entrySource: string
	loadedPackages: NonNullable<
		Parameters<typeof resolveKodyDependenciesForEntryPoint>[0]['loadedPackages']
	>
}) {
	return resolveKodyDependenciesForEntryPoint({
		env: input.env ?? ({} as Env),
		baseUrl: 'https://kody.dev',
		userId: ownerIdFromStored('user-1'),
		sourceFiles: { 'entry.ts': input.entrySource },
		entryPoint: 'entry.ts',
		loadedPackages: input.loadedPackages,
	})
}

const wake = createLoadedPackage({
	kodyId: 'wake',
	exports: { './whoami': './src/whoami.ts' },
	files: {
		'src/whoami.ts': 'export default async function whoami() { return 1 }',
	},
})

test('a dependency lookup failure wins over an unpublished sibling', async () => {
	const unpublished = {
		...wake,
		source: { ...wake.source, published_commit: null },
	}
	const loadedPackages = new Map([[wake.row.name, unpublished]])
	const unpublishedImport = `import "kody:${wake.row.name}"`
	await expect(
		resolveDependencies({ entrySource: unpublishedImport, loadedPackages }),
	).rejects.toThrow('has no published commit.')

	const error = new Error('D1 unavailable')
	const first = vi.fn(async () => {
		await new Promise<void>((resolve) => setImmediate(resolve))
		throw error
	})
	await expect(
		resolveDependencies({
			env: {
				APP_DB: { prepare: () => ({ bind: () => ({ first }) }) },
			} as unknown as Env,
			entrySource: `${unpublishedImport}\nimport "kody:@example/other"`,
			loadedPackages,
		}),
	).rejects.toBe(error)
	expect(first).toHaveBeenCalled()
})

test('a self-import resolves a newly added export from staged source, not a saved package', async () => {
	const stagedManifest = JSON.stringify({
		name: '@example/demo',
		exports: { '.': './src/main.ts', './new': './src/new.ts' },
		kody: { id: 'demo', description: 'Example package' },
	})
	await expect(
		resolveKodyDependenciesForEntryPoint({
			env: {} as Env,
			baseUrl: 'https://kody.test',
			userId: ownerIdFromStored('user-1'),
			sourceFiles: {
				'package.json': stagedManifest,
				'src/main.ts': 'export { default } from "kody:@example/demo/new"',
				'src/new.ts': 'export default 42',
			},
			entryPoint: 'src/main.ts',
			loadedPackages: new Map(),
		}),
	).resolves.toEqual([])
})

test('every imported export of a dependency seeds the transitive walk', async () => {
	const relay = createLoadedPackage({
		kodyId: 'relay',
		exports: { './a-run': './src/a-run.ts', './z-ping': './src/z-ping.ts' },
		files: {
			'src/a-run.ts': `import whoami from 'kody:@kentcdodds/wake/whoami'
export default async function run() { return await whoami() }`,
			'src/z-ping.ts': 'export default async function ping() { return 1 }',
		},
	})
	const dependencies = await resolveDependencies({
		entrySource: `import run from 'kody:@kentcdodds/relay/a-run'
import ping from 'kody:@kentcdodds/relay/z-ping'
export default async function main() { return [await run(), await ping()] }`,
		loadedPackages: new Map([
			['@kentcdodds/relay', relay],
			['@kentcdodds/wake', wake],
		]),
	})
	expect(dependencies).toEqual([
		expect.objectContaining({ packageId: relay.row.id }),
		expect.objectContaining({ packageId: wake.row.id, transitive: true }),
	])
	expect(dependencies[0]).not.toHaveProperty('transitive')
})

test('a package imported directly and transitively stays a direct dependency', async () => {
	const relay = createLoadedPackage({
		kodyId: 'relay',
		exports: { './run': './src/run.ts' },
		files: {
			'src/run.ts': `import whoami from 'kody:@kentcdodds/wake/whoami'
export default async function run() { return await whoami() }`,
		},
	})
	const dependencies = await resolveDependencies({
		entrySource: `import run from 'kody:@kentcdodds/relay/run'
import whoami from 'kody:@kentcdodds/wake/whoami'
export default async function main() { return [await run(), await whoami()] }`,
		loadedPackages: new Map([
			['@kentcdodds/relay', relay],
			['@kentcdodds/wake', wake],
		]),
	})
	expect(dependencies.map((dependency) => dependency.packageId)).toEqual([
		relay.row.id,
		wake.row.id,
	])
	expect(dependencies.some((dependency) => dependency.transitive)).toBe(false)
})

test('dependencies record their own capability declarations', async () => {
	const relay = createLoadedPackage({
		kodyId: 'relay',
		exports: { './run': './src/run.ts' },
		files: {
			'src/run.ts': `import whoami from 'kody:@kentcdodds/wake/whoami'
export default async function run() { return await whoami() }`,
		},
		capabilities: ['secretList'],
	})
	const declaringWake = createLoadedPackage({
		kodyId: 'wake',
		exports: { './whoami': './src/whoami.ts' },
		files: {
			'src/whoami.ts': 'export default async function whoami() { return 1 }',
		},
		capabilities: ['jobList'],
	})
	const dependencies = await resolveDependencies({
		entrySource: `import run from 'kody:@kentcdodds/relay/run'
export default async function main() { return await run() }`,
		loadedPackages: new Map([
			['@kentcdodds/relay', relay],
			['@kentcdodds/wake', declaringWake],
		]),
	})
	expect(dependencies).toEqual([
		expect.objectContaining({
			packageId: relay.row.id,
			capabilities: ['secretList'],
		}),
		expect.objectContaining({
			packageId: declaringWake.row.id,
			transitive: true,
			capabilities: ['jobList'],
		}),
	])
})

test('a dependency without declarations records no capabilities field', async () => {
	const dependencies = await resolveDependencies({
		entrySource: `import whoami from 'kody:@kentcdodds/wake/whoami'
export default async function main() { return await whoami() }`,
		loadedPackages: new Map([['@kentcdodds/wake', wake]]),
	})
	expect(dependencies[0]).not.toHaveProperty('capabilities')
})
