import { expect, test, vi } from 'vitest'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { readCoMovingImports } from './co-moving-order.ts'

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: vi.fn(),
}))
vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', () => ({
	readPublishedSourceSnapshot: vi.fn(),
}))
vi.mock('#worker/outbound/typed-failure.ts', () => ({
	reportHandledError: vi.fn(),
}))

const packages = [
	{ id: 'alpha', name: '@source/alpha', sourceId: 'source-alpha' },
	{ id: 'beta', name: '@source/beta', sourceId: 'source-beta' },
]

function snapshot(files: Record<string, string>) {
	return { files } as Awaited<ReturnType<typeof readPublishedSourceSnapshot>>
}

function source(id: string): EntitySourceRow {
	return {
		id,
		source_root: '/packages/pkg',
		manifest_path: 'packages/pkg/package.json',
		published_commit: 'published',
	} as EntitySourceRow
}

test('only imports inside the package root are co-moving dependencies', async () => {
	vi.mocked(getEntitySourceById).mockImplementation(async (_db, id) =>
		source(id),
	)
	vi.mocked(readPublishedSourceSnapshot).mockImplementation(async (input) =>
		snapshot(
			input.sourceId === 'source-alpha'
				? {
						'packages/pkg/package.json': '{"name":"@source/alpha"}',
						'packages/pkg/index.ts': 'export const alpha = 1',
						'examples/demo.ts': "import { beta } from 'kody:@source/beta'",
					}
				: {
						'packages/pkg/package.json': '{"name":"@source/beta"}',
						'packages/pkg/index.ts':
							"export { alpha } from 'kody:@source/alpha'",
					},
		),
	)
	const { imports, unread } = await readCoMovingImports({
		env: {} as Env,
		packages,
	})
	expect(imports).toEqual(
		new Map([
			['alpha', []],
			['beta', ['alpha']],
		]),
	)
	expect(unread).toEqual(new Set())
})

test('a source read that keeps failing is unread, and one that recovers is read', async () => {
	vi.mocked(getEntitySourceById).mockImplementation(async (_db, id) =>
		source(id),
	)
	const failures = new Map([
		['source-alpha', 2],
		['source-beta', 1],
	])
	vi.mocked(readPublishedSourceSnapshot).mockImplementation(async (input) => {
		const left = failures.get(input.sourceId) ?? 0
		if (left > 0) {
			failures.set(input.sourceId, left - 1)
			throw new Error('KV unavailable')
		}
		return snapshot({
			'packages/pkg/package.json': '{}',
			'packages/pkg/index.ts': "export { alpha } from 'kody:@source/alpha'",
		})
	})
	const { imports, unread } = await readCoMovingImports({
		env: {} as Env,
		packages,
	})
	expect(unread).toEqual(new Set(['alpha']))
	expect(imports.get('beta')).toEqual(['alpha'])
})

test('co-moving imports include a static specifier with an escaped prefix', async () => {
	vi.mocked(getEntitySourceById).mockImplementation(async (_db, id) =>
		source(id),
	)
	vi.mocked(readPublishedSourceSnapshot).mockImplementation(async (input) =>
		snapshot({
			'packages/pkg/package.json': '{}',
			'packages/pkg/index.ts':
				input.sourceId === 'source-beta'
					? "export { alpha } from 'kody\\x3a@source/alpha'"
					: 'export const alpha = 1',
		}),
	)
	const { imports, unread } = await readCoMovingImports({
		env: {} as Env,
		packages,
	})
	expect(unread.size).toBe(0)
	expect(imports.get('beta')).toEqual(['alpha'])
})

test('co-moving imports skip non-script files and fail closed on a malformed script', async () => {
	vi.mocked(reportHandledError).mockClear()
	vi.mocked(getEntitySourceById).mockImplementation(async (_db, id) =>
		source(id),
	)
	vi.mocked(readPublishedSourceSnapshot).mockImplementation(async (input) =>
		snapshot({
			'packages/pkg/README.md': '# Using kody:@source/alpha',
			'packages/pkg/config.json': '{"module":"kody:@source/alpha"}',
			'packages/pkg/index.ts':
				input.sourceId === 'source-beta'
					? "import { alpha } from 'kody:@source/alpha'\nexport const ="
					: 'export const alpha = 1',
		}),
	)
	const { imports, unread } = await readCoMovingImports({
		env: {} as Env,
		packages,
	})
	expect(imports.get('alpha')).toEqual([])
	expect(unread).toEqual(new Set(['beta']))
	expect(
		vi
			.mocked(reportHandledError)
			.mock.calls.filter(
				([label]) => label === 'collect-module-import-nodes-parse',
			),
	).toHaveLength(1)
})
