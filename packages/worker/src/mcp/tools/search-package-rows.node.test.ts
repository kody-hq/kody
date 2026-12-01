import { afterEach, expect, test, vi } from 'vitest'

const loadSource = vi.fn()

let publishedCommit = 'commit-1'

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceBySourceId: (...args: Array<unknown>) => loadSource(...args),
	loadPackageSourceRowForUser: () =>
		Promise.resolve({
			published_commit: publishedCommit,
			manifest_path: 'package.json',
			source_root: '/',
		}),
}))
vi.mock('#worker/module-source.ts', () => ({
	loadModuleSourceParser: () => Promise.resolve({}),
}))
vi.mock('#worker/package-registry/package-readme.ts', () => ({
	buildPackageReadmeSnippet: () => ({ text: 'readme', truncated: false }),
}))
vi.mock('#worker/package-registry/manifest.ts', () => ({
	buildPackageSearchProjection: () => ({
		name: '@kody/example',
		kodyId: 'example',
		description: 'Example',
		tags: [],
		searchText: null,
		hasApp: false,
		isPrivate: false,
		appEntry: null,
		exports: [{ subpath: './send' }],
		jobs: [],
		subscriptions: [],
		webhooks: [],
	}),
}))

const { buildSavedPackageSearchRows } = await import('./search-package-rows.ts')

function makeMemoryCaches() {
	const store = new Map<string, string>()
	return {
		store,
		open: () =>
			Promise.resolve({
				match: (request: Request) => {
					const body = store.get(request.url)
					return Promise.resolve(
						body === undefined ? undefined : new Response(body),
					)
				},
				put: async (request: Request, response: Response) => {
					store.set(request.url, await response.text())
				},
			}),
	}
}

function makeRecord(updatedAt: string) {
	return {
		id: 'pkg-1',
		userId: 'person-1',
		sourceId: 'source-1',
		name: '@kody/example',
		kodyId: 'example',
		description: 'Example',
		tags: [],
		searchText: null,
		hasApp: false,
		isPrivate: false,
		updatedAt,
	} as unknown as Parameters<
		typeof buildSavedPackageSearchRows
	>[0]['records'][number]
}

async function hydrateFresh(record: ReturnType<typeof makeRecord>) {
	const { rows } = await buildSavedPackageSearchRows({
		env: {} as Env,
		baseUrl: 'https://kody.test',
		userId: 'person-1',
		records: [record],
	})
	return await rows[0]!.hydrate!()
}

afterEach(() => {
	publishedCommit = 'commit-1'
	vi.unstubAllGlobals()
	loadSource.mockReset()
})

test('a cold isolate reuses the shared projection until the record changes', async () => {
	const memory = makeMemoryCaches()
	vi.stubGlobal('caches', memory)
	loadSource.mockImplementation(() =>
		Promise.resolve({
			source: { published_commit: publishedCommit },
			manifest: {},
			files: {},
		}),
	)

	const first = await hydrateFresh(makeRecord('2026-11-30T00:00:00Z'))
	expect(first.projection.exports).toEqual([{ subpath: './send' }])
	expect(loadSource).toHaveBeenCalledTimes(1)
	expect(memory.store.size).toBe(1)

	// New rows (as on a cold isolate) read the shared copy, not the source.
	const second = await hydrateFresh(makeRecord('2026-11-30T00:00:00Z'))
	expect(second).toEqual(first)
	expect(loadSource).toHaveBeenCalledTimes(1)

	// A publish bumps updatedAt, so the key changes and the source reloads.
	await hydrateFresh(makeRecord('2026-12-01T00:00:00Z'))
	expect(loadSource).toHaveBeenCalledTimes(2)
	expect(memory.store.size).toBe(2)

	// A publish rollback moves the commit without touching the record.
	publishedCommit = 'commit-2'
	await hydrateFresh(makeRecord('2026-12-01T00:00:00Z'))
	expect(loadSource).toHaveBeenCalledTimes(3)
	expect(memory.store.size).toBe(3)
})

test('hydration still loads the source when the Cache API is absent', async () => {
	loadSource.mockImplementation(() =>
		Promise.resolve({
			source: { published_commit: publishedCommit },
			manifest: {},
			files: {},
		}),
	)
	await hydrateFresh(makeRecord('2026-11-30T00:00:00Z'))
	await hydrateFresh(makeRecord('2026-11-30T00:00:00Z'))
	expect(loadSource).toHaveBeenCalledTimes(2)
})

test('a publish between source reads skips the shared write', async () => {
	const memory = makeMemoryCaches()
	vi.stubGlobal('caches', memory)
	loadSource.mockImplementation(() =>
		Promise.resolve({
			source: { published_commit: 'commit-newer' },
			manifest: {},
			files: {},
		}),
	)
	await hydrateFresh(makeRecord('2026-11-30T00:00:00Z'))
	expect(memory.store.size).toBe(0)
	await hydrateFresh(makeRecord('2026-11-30T00:00:00Z'))
	expect(loadSource).toHaveBeenCalledTimes(2)
})
