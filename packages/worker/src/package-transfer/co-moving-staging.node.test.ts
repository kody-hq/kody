import { expect, test, vi } from 'vitest'
import type { OrgTransferPlan } from '#worker/org-transfer/plan.ts'
import type { OrgTransferSnapshot } from '#worker/org-transfer/snapshot.ts'
import {
	loadPackageSourceBySourceId,
	loadPackageSourceRowForUser,
} from '#worker/package-registry/source.ts'
import { resolveSavedPackageImport } from '#worker/package-runtime/package-import-resolution.ts'
import {
	runWithStagedTransferPackages,
	stagedTransferPackageByName,
	type StagedTransferPackage,
} from '#worker/package-runtime/staged-transfer-overlay.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	orderCoMovingPackages,
	readCoMovingImports,
} from './co-moving-order.ts'
import { reviewTransferReleases } from './release-plan.ts'
import { backgroundTransferStagingTtlSeconds } from './planning-windows.ts'
import { reviewStagedTransferCapabilities } from './review-staged-capabilities.ts'
import {
	stageRenamedTransferRelease,
	type TransferStage,
} from './stage-release.ts'

vi.mock('./co-moving-order.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	readCoMovingImports: vi.fn(),
}))
vi.mock('./stage-release.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	stageRenamedTransferRelease: vi.fn(),
}))
vi.mock(
	'#worker/package-runtime/staged-transfer-packages.ts',
	async (importOriginal) => ({
		...(await importOriginal<Record<string, unknown>>()),
		loadStagedTransferPackages: vi.fn(
			async (input: {
				toOwnerId: string
				refs: Array<{
					packageId: string
					packageName: string
					sourceId: string
					commit: string
				}>
			}) =>
				input.refs.map((ref) => ({
					row: {
						id: ref.packageId,
						userId: input.toOwnerId,
						name: ref.packageName,
						sourceId: ref.sourceId,
					},
					source: {
						id: ref.sourceId,
						user_id: input.toOwnerId,
						published_commit: ref.commit,
					},
					files: {},
				})),
		),
	}),
)
vi.mock('./review-staged-capabilities.ts', () => ({
	reviewStagedTransferCapabilities: vi.fn(async () => ({
		capabilitySet: { fingerprint: 'capabilities' },
	})),
}))

// The batch shape: a card package importing a factory and a shared library,
// the factory importing that library and two more.
const batch = new Map([
	['cards', ['factory', 'library']],
	['factory', ['library', 'lint', 'review']],
	['library', []],
	['lint', []],
	['review', []],
])

test('co-moving packages order after the co-moving packages they import', () => {
	expect(orderCoMovingPackages(batch)).toEqual({
		levels: [['library', 'lint', 'review'], ['factory'], ['cards']],
		imports: batch,
		cycle: null,
	})
})

test('an import cycle leaves its packages and their importers unordered and is named', () => {
	const order = orderCoMovingPackages(
		new Map([
			['cards', ['factory']],
			['factory', ['library']],
			['library', ['factory']],
			['lint', []],
		]),
	)
	expect(order.levels).toEqual([['lint']])
	expect(order.cycle).toEqual(['factory', 'library'])
})

function plan(ids: Array<string>) {
	return {
		from: { id: 'source-org', slug: 'source' },
		to: { id: 'target-org', slug: 'target' },
		moves: {
			saved_packages: ids.map((id) => ({
				id,
				name: `@source/${id}`,
				kody_id: id,
				source_id: `source-${id}`,
				is_internet_visible: 0,
			})),
		},
		orphans: [],
	} as unknown as OrgTransferPlan
}

function stageOf(packageId: string): { stage: TransferStage } {
	return {
		stage: {
			packageId,
			sourceId: `source-${packageId}`,
			repoId: `repo-${packageId}`,
			expectedHead: 'published',
			commit: `staged-${packageId}`,
			ref: `ref-${packageId}`,
			branch: `branch-${packageId}`,
			contentHash: 'content',
			refHash: 'ref-hash',
			filesKey: `files-${packageId}`,
			expiresAt: Date.now() + 600_000,
			bundles: [],
		},
	}
}

async function review(
	imports: Map<string, Array<string>>,
	failing = new Set<string>(),
	unread = new Set<string>(),
) {
	const staged: Array<string> = []
	vi.mocked(readCoMovingImports).mockResolvedValueOnce({ imports, unread })
	vi.mocked(stageRenamedTransferRelease).mockReset()
	vi.mocked(stageRenamedTransferRelease).mockImplementation(async (input) => {
		staged.push(input.packageId)
		return failing.has(input.packageId)
			? { failure: 'renamed_build_failed', message: 'Build failed.' }
			: stageOf(input.packageId)
	})
	const result = await reviewTransferReleases({
		env: {} as Env,
		baseUrl: 'https://example.test',
		plan: plan([...imports.keys()]),
		snapshot: { targetMembers: new Map() } as unknown as OrgTransferSnapshot,
		actorUserId: 'person-admin',
		canStage: true,
		mappingsMoved: [],
	})
	return { result, staged }
}

test('the stored review uses the background staging TTL', async () => {
	const { kv } = createMemoryKvNamespace()
	const put = vi.spyOn(kv, 'put')
	const ttl = backgroundTransferStagingTtlSeconds
	vi.mocked(stageRenamedTransferRelease).mockResolvedValueOnce(
		stageOf('package'),
	)
	const reviewed = await reviewTransferReleases({
		env: { BUNDLE_ARTIFACTS_KV: kv } as Env,
		baseUrl: 'https://example.test',
		plan: plan(['package']),
		snapshot: { targetMembers: new Map() } as unknown as OrgTransferSnapshot,
		actorUserId: 'person-admin',
		canStage: true,
		mappingsMoved: [],
		stagingTtlSeconds: ttl,
	})
	await reviewed.remember('fingerprint')
	expect(put).toHaveBeenCalledWith(
		'package-transfer:plan:fingerprint:person-admin',
		expect.any(String),
		{ expirationTtl: ttl },
	)
})

test('staging builds each package against the staged releases of the co-moving packages it imports', async () => {
	const visibleAtReview = new Map<string, Array<string>>()
	vi.mocked(reviewStagedTransferCapabilities).mockImplementation(
		async ({ stage }) => {
			visibleAtReview.set(
				stage.packageId,
				[...batch.keys()].filter((id) =>
					stagedTransferPackageByName('target-org', `@target/${id}`),
				),
			)
			return { capabilitySet: { fingerprint: 'capabilities' } } as Awaited<
				ReturnType<typeof reviewStagedTransferCapabilities>
			>
		},
	)
	const { result, staged } = await review(batch)
	expect(staged).toEqual(['library', 'lint', 'review', 'factory', 'cards'])
	const dependencies = (id: string) =>
		vi
			.mocked(stageRenamedTransferRelease)
			.mock.calls.find(([input]) => input.packageId === id)![0]
			.stagedDependencies
	expect(dependencies('library')).toEqual([])
	expect(dependencies('factory')).toEqual(
		['library', 'lint', 'review'].map((id) => ({
			packageId: id,
			fromOwnerId: 'source-org',
			packageName: `@target/${id}`,
			sourceId: `source-${id}`,
			commit: `staged-${id}`,
			filesKey: `files-${id}`,
		})),
	)
	// Transitive: the factory's staged source imports the others by their
	// target names, so the card build needs them too.
	expect(dependencies('cards')?.map((dep) => dep.packageId)).toEqual([
		'factory',
		'library',
		'lint',
		'review',
	])
	expect(result.reviewed.map((pkg) => pkg.id)).toEqual([...batch.keys()])
	expect(result.reviewed.every((pkg) => 'stage' in pkg.release)).toBe(true)
	// Capability review resolves the same staged dependencies as the build.
	expect(visibleAtReview.get('library')).toEqual([])
	expect(visibleAtReview.get('cards')).toEqual([
		'factory',
		'library',
		'lint',
		'review',
	])
})

test('a package whose imports could not be read is refused, and so are its importers', async () => {
	const { result, staged } = await review(
		batch,
		new Set(),
		new Set(['factory']),
	)
	expect(staged).toEqual(['library', 'lint', 'review'])
	const release = (id: string) =>
		result.reviewed.find((pkg) => pkg.id === id)?.release
	expect(release('factory')).toEqual({
		failure: 'published_source_read_failed',
		message: expect.stringContaining(
			'Could not verify retained bundle dependencies',
		),
	})
	expect(release('cards')).toEqual({
		failure: 'renamed_build_failed',
		message: expect.stringContaining('imports @target/factory'),
	})
})

test('a package whose co-moving dependency failed to stage is refused without building', async () => {
	const { result, staged } = await review(batch, new Set(['factory']))
	expect(staged).not.toContain('cards')
	expect(result.reviewed.find((pkg) => pkg.id === 'cards')?.release).toEqual({
		failure: 'renamed_build_failed',
		message: expect.stringContaining('imports @target/factory'),
	})
})

test('a dependency cycle in the batch is refused with a named finding', async () => {
	const { result, staged } = await review(
		new Map([
			['cards', ['factory']],
			['factory', ['library']],
			['library', ['factory']],
			['lint', []],
		]),
	)
	expect(staged).toEqual(['lint'])
	const message =
		'packages moving in this batch import each other in a cycle (@target/factory -> @target/library -> @target/factory)'
	for (const id of ['cards', 'factory', 'library'])
		expect(result.reviewed.find((pkg) => pkg.id === id)?.release).toEqual({
			failure: 'transfer_dependency_cycle',
			message: expect.stringContaining(message),
		})
	expect(
		result.reports.find((report) => report.id === 'factory')?.staging,
	).toMatchObject({
		failure: 'transfer_dependency_cycle',
		message: expect.stringContaining(message),
	})
})

test('imports and sources of staged co-moving packages resolve in the target org', async () => {
	const staged: StagedTransferPackage = {
		row: {
			id: 'factory',
			userId: 'target-org',
			name: '@target/factory',
			kodyId: 'factory',
			sourceId: 'source-factory',
		} as SavedPackageRecord,
		source: {
			id: 'source-factory',
			user_id: 'target-org',
			manifest_path: 'package.json',
			published_commit: 'staged-factory',
			serving_commit: 'staged-factory',
		} as EntitySourceRow,
		files: {
			'package.json': JSON.stringify({
				name: '@target/factory',
				exports: { '.': './index.ts' },
				kody: { id: 'factory', description: 'Test package' },
			}),
			'index.ts': 'export const factory = 1',
		},
	}
	const db = {
		prepare() {
			throw new Error('Staged packages resolve without reading D1.')
		},
	} as unknown as D1Database
	const env = { APP_DB: db } as Env
	await runWithStagedTransferPackages('target-org', [staged], async () => {
		expect(
			await resolveSavedPackageImport({
				db,
				userId: 'target-org',
				specifier: 'kody:@target/factory',
			}),
		).toEqual({ row: staged.row })
		expect(
			await loadPackageSourceRowForUser({
				env,
				userId: 'target-org',
				sourceId: 'source-factory',
			}),
		).toBe(staged.source)
		expect(
			await loadPackageSourceBySourceId({
				env,
				baseUrl: 'https://example.test',
				userId: 'target-org',
				sourceId: 'source-factory',
			}),
		).toMatchObject({
			source: { published_commit: 'staged-factory' },
			files: staged.files,
		})
		// Another org never sees them.
		await expect(
			resolveSavedPackageImport({
				db,
				userId: 'other-org',
				specifier: 'kody:@target/factory',
			}),
		).rejects.toThrow('without reading D1')
	})
	await expect(
		resolveSavedPackageImport({
			db,
			userId: 'target-org',
			specifier: 'kody:@target/factory',
		}),
	).rejects.toThrow('without reading D1')
})
