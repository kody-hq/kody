import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import type * as PublishedBundleArtifactRepo from '#worker/repo/published-bundle-artifacts-repo.ts'
import type * as PublishedRuntimeArtifacts from './published-runtime-artifacts.ts'
import {
	isPublishedPackageArtifactBuiltForCommit,
	loadPublishedBundleArtifactByIdentity,
	rebuildPublishedPackageArtifacts,
	reusePublishedPackageArtifactIfUnchanged,
} from './published-bundle-artifacts.ts'

import type { advanceServingCommit } from '#worker/package-capabilities/serving-commit-advance.ts'

vi.mock('#worker/package-capabilities/serving-commit-advance.ts', async () => {
	const { advanceEntitySourceServingCommit } =
		await import('#worker/repo/entity-sources.ts')
	return {
		advanceServingCommit: (input: Parameters<typeof advanceServingCommit>[0]) =>
			advanceEntitySourceServingCommit(input.env.APP_DB, {
				id: input.sourceId,
				userId: input.userId,
				commit: input.commit,
			}),
	}
})

const mockModule = vi.hoisted(() => ({
	getEntitySourceById: vi.fn(),
	getEntitySourceByIdForUser: vi.fn(),
	listEntitySourcesByIds: vi.fn((_db: unknown, ids: ReadonlyArray<string>) =>
		Effect.tryPromise({
			try: async () => {
				const sources = []
				for (const id of ids) {
					const forUser = await mockModule.getEntitySourceByIdForUser(_db, {
						id,
						userId: ownerIdFromStored('user-1'),
					})
					if (forUser) {
						sources.push(forUser)
						continue
					}
					const any = await mockModule.getEntitySourceById(_db, id)
					if (any) sources.push(any)
				}
				return sources
			},
			catch: (error) => error,
		}),
	),
	getPublishedBundleArtifactByIdentity: vi.fn(),
	listPublishedBundleArtifactsByIdentities: vi.fn(),
	identityKey: (identity: {
		sourceId: string
		artifactKind: string
		artifactName: string | null
		entryPoint: string
	}) =>
		[
			identity.sourceId,
			identity.artifactKind,
			identity.artifactName ?? '',
			identity.entryPoint,
		].join('\0'),
	fanOutListPublishedBundleArtifactsByIdentities: async (
		db: unknown,
		input: {
			userId: string
			identities: ReadonlyArray<{
				sourceId: string
				artifactKind: string
				artifactName: string | null
				entryPoint: string
			}>
		},
	) => {
		const found = new Map<string, unknown>()
		for (const identity of input.identities) {
			const row = await mockModule.getPublishedBundleArtifactByIdentity(db, {
				userId: input.userId,
				...identity,
			})
			if (row) {
				found.set(mockModule.identityKey(identity), row)
			}
		}
		return found
	},
	insertPublishedBundleArtifactRow: vi.fn(),
	readPublishedBundleArtifact: vi.fn(),
	readPublishedSourceSnapshot: vi.fn(),
	updatePublishedBundleArtifactRow: vi.fn(),
	upsertPublishedBundleArtifactRow: vi.fn(
		(db: unknown, input: { userId: string; sourceId: string }) =>
			Effect.tryPromise({
				try: async () => {
					const existing =
						await mockModule.getPublishedBundleArtifactByIdentity(db, input)
					if (existing) {
						await mockModule.updatePublishedBundleArtifactRow(db, {
							id: existing.id,
							...input,
						})
						return existing.id
					}
					return await mockModule.insertPublishedBundleArtifactRow(db, input)
				},
				catch: (error) => error,
			}),
	),
	upsertPublishedBundleArtifactRows: vi.fn(
		async (
			db: unknown,
			inputs: ReadonlyArray<{ userId: string; sourceId: string }>,
		) => {
			const ids: Array<string | null> = []
			for (const input of inputs) {
				ids.push(
					await runEdge(mockModule.upsertPublishedBundleArtifactRow(db, input)),
				)
			}
			return ids
		},
	),
	writePublishedBundleArtifact: vi.fn(),
}))

beforeEach(() => {
	mockModule.listPublishedBundleArtifactsByIdentities.mockImplementation(
		mockModule.fanOutListPublishedBundleArtifactsByIdentities,
	)
})

vi.mock('#worker/repo/entity-sources.ts', () => ({
	advanceEntitySourceServingCommit: () => Effect.succeed(true),
	getEntitySourceById: (...args: Array<unknown>) =>
		effectFromMock(mockModule.getEntitySourceById(...args)),
	getEntitySourceByIdForUser: (...args: Array<unknown>) =>
		effectFromMock(mockModule.getEntitySourceByIdForUser(...args)),
	listEntitySourcesByIds: (db: unknown, ids: ReadonlyArray<string>) =>
		effectFromMock(mockModule.listEntitySourcesByIds(db, ids)),
}))

vi.mock('#worker/repo/published-bundle-artifacts-repo.ts', async () => {
	const actual = await vi.importActual<typeof PublishedBundleArtifactRepo>(
		'#worker/repo/published-bundle-artifacts-repo.ts',
	)
	mockModule.identityKey = actual.publishedBundleArtifactIdentityKey
	return {
		...actual,
		getPublishedBundleArtifactByIdentity: (...args: Array<unknown>) =>
			effectFromMock(mockModule.getPublishedBundleArtifactByIdentity(...args)),
		listPublishedBundleArtifactsByIdentities: (...args: Array<unknown>) =>
			effectFromMock(
				mockModule.listPublishedBundleArtifactsByIdentities(...args),
			),
		insertPublishedBundleArtifactRow: (...args: Array<unknown>) =>
			effectFromMock(mockModule.insertPublishedBundleArtifactRow(...args)),
		updatePublishedBundleArtifactRow: (...args: Array<unknown>) =>
			effectFromMock(mockModule.updatePublishedBundleArtifactRow(...args)),
		upsertPublishedBundleArtifactRow: (
			...args: Parameters<
				typeof PublishedBundleArtifactRepo.upsertPublishedBundleArtifactRow
			>
		) => effectFromMock(mockModule.upsertPublishedBundleArtifactRow(...args)),
		upsertPublishedBundleArtifactRows: (
			...args: Parameters<
				typeof PublishedBundleArtifactRepo.upsertPublishedBundleArtifactRows
			>
		) => effectFromMock(mockModule.upsertPublishedBundleArtifactRows(...args)),
	}
})

vi.mock('./published-runtime-artifacts.ts', async () => {
	const actual = await vi.importActual<typeof PublishedRuntimeArtifacts>(
		'./published-runtime-artifacts.ts',
	)
	const Effect = await import('effect/Effect')
	const fromMock =
		(mock: (...args: Array<unknown>) => unknown) =>
		(...args: Array<unknown>) =>
			Effect.sync(() => mock(...args))
	return {
		...actual,
		readPublishedBundleArtifact: fromMock((...args) =>
			mockModule.readPublishedBundleArtifact(...args),
		),
		readPublishedSourceSnapshot: fromMock((...args) =>
			mockModule.readPublishedSourceSnapshot(...args),
		),
		writePublishedBundleArtifact: fromMock((...args) =>
			mockModule.writePublishedBundleArtifact(...args),
		),
	}
})

const kvEnv = { APP_DB: {}, BUNDLE_ARTIFACTS_KV: {} } as unknown as Env
const envWithoutKv = { APP_DB: {} } as unknown as Env

function makeRow(overrides: Record<string, unknown> = {}) {
	return {
		id: 'artifact-row-1',
		userId: ownerIdFromStored('user-1'),
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
		artifactKind: 'module',
		artifactName: '.',
		entryPoint: 'src/index.ts',
		kvKey: 'kv:module',
		dependenciesJson: '[]',
		createdAt: '2026-05-13T00:00:00.000Z',
		updatedAt: '2026-05-13T00:00:00.000Z',
		...overrides,
	}
}

function makeKvArtifact(overrides: Record<string, unknown> = {}) {
	return {
		version: 1,
		kind: 'module',
		artifactName: '.',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
		entryPoint: 'src/index.ts',
		mainModule: 'dist/index.js',
		modules: { 'dist/index.js': 'export default {}' },
		dependencies: [],
		dynamicDependencies: [],
		packageContext: null,
		createdAt: '2026-05-13T00:00:00.000Z',
		...overrides,
	}
}

function makeBuilder(prefix: string, body: string) {
	return vi.fn(({ entryPoint }: { entryPoint: string }) => {
		const mainModule = `dist/${prefix}${entryPoint.replaceAll('/', '_')}.js`
		return Effect.succeed({
			mainModule,
			modules: { [mainModule]: body },
			dependencies: [],
		})
	})
}

type RebuildInput = Parameters<typeof rebuildPublishedPackageArtifacts>[0]

function makeRebuildInput(input: {
	name: string
	description: string
	kody?: Record<string, unknown>
	exports?: Record<string, string>
	hasApp?: boolean
	publishedCommit?: string
	env?: Env
	buildAppBundle?: RebuildInput['buildAppBundle']
	buildModuleBundle?: RebuildInput['buildModuleBundle']
	buildImportableModuleBundle?: RebuildInput['buildImportableModuleBundle']
}): RebuildInput {
	const kodyId = input.name.split('/')[1]!
	return {
		env:
			input.env ??
			({
				APP_DB: {},
				BUNDLE_ARTIFACTS_KV: {
					get: async () => null,
					put: async () => undefined,
					delete: async () => undefined,
				},
			} as unknown as Env),
		userId: ownerIdFromStored('user-1'),
		source: {
			id: 'source-1',
			user_id: ownerIdFromStored('user-1'),
			entity_kind: 'package',
			entity_id: 'pkg-1',
			repo_id: 'repo-1',
			published_commit: input.publishedCommit ?? 'commit-1',
			indexed_commit: null,
			manifest_path: 'package.json',
			source_root: '/',
			last_external_check_at: null,
			external_check_until: null,
			created_at: '2026-04-30T00:00:00.000Z',
			updated_at: '2026-04-30T00:00:00.000Z',
		},
		savedPackage: {
			id: 'pkg-1',
			userId: ownerIdFromStored('user-1'),
			name: input.name,
			kodyId,
			description: input.description,
			tags: [],
			searchText: null,
			sourceId: 'source-1',
			hasApp: input.hasApp ?? false,
			hasSkills: false,
			hidden: false,
			isPrivate: false,
			isInternetVisible: false,
			lockedAt: null,
			createdAt: '2026-04-30T00:00:00.000Z',
			updatedAt: '2026-04-30T00:00:00.000Z',
		},
		manifest: {
			name: input.name,
			exports: input.exports ?? { '.': './src/index.ts' },
			kody: { id: kodyId, description: input.description, ...input.kody },
		},
		buildAppBundle: input.buildAppBundle ?? vi.fn(),
		buildAppClientBundle: vi.fn(),
		buildModuleBundle: input.buildModuleBundle ?? vi.fn(),
		buildImportableModuleBundle: input.buildImportableModuleBundle ?? vi.fn(),
	} as RebuildInput
}

function stubFreshRebuildPersistence(kvKey = 'kv:key') {
	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(null),
	)
	mockModule.writePublishedBundleArtifact.mockReturnValue(Effect.succeed(kvKey))
	// D1 upsert must return an id before KV is written.
	mockModule.insertPublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed('row-id'),
	)
}

test('isPublishedBundleArtifactCurrentForCommit rejects prior-commit leftovers', async () => {
	const { isPublishedBundleArtifactCurrentForCommit } =
		await import('./published-bundle-artifacts.ts')
	expect(
		isPublishedBundleArtifactCurrentForCommit({
			artifact: { publishedCommit: 'commit-old' },
			rowPublishedCommit: 'commit-old',
			currentPublishedCommit: 'commit-new',
		}),
	).toBe(false)
	expect(
		isPublishedBundleArtifactCurrentForCommit({
			artifact: { publishedCommit: 'commit-new' },
			rowPublishedCommit: 'commit-new',
			currentPublishedCommit: 'commit-new',
		}),
	).toBe(true)
	expect(
		isPublishedBundleArtifactCurrentForCommit({
			artifact: { publishedCommit: 'commit-new' },
			rowPublishedCommit: 'commit-old',
			currentPublishedCommit: 'commit-new',
		}),
	).toBe(false)
})

test('loadPublishedBundleArtifactByIdentity treats mismatched and malformed KV artifact payloads as cache misses', async () => {
	const identity = {
		sourceId: 'source-email-received-subscriber',
		publishedCommit: 'commit-email-received-subscriber',
		artifactKind: 'importable-module',
		artifactName: './workflow-approved-email',
		entryPoint: 'src/workflow-approved-email.ts',
	}
	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(
			makeRow({ ...identity, kvKey: 'kv:workflow-approved-email' }),
		),
	)
	mockModule.readPublishedBundleArtifact
		.mockReturnValueOnce(
			Effect.succeed(
				makeKvArtifact({
					kind: 'importable-module',
					sourceId: 'source-ai-chat',
					publishedCommit: 'commit-ai-chat',
					packageContext: {
						packageId: 'pkg-ai-chat',
						kodyId: 'ai-chat',
						sourceId: 'source-ai-chat',
					},
				}),
			),
		)
		.mockReturnValueOnce(
			Effect.succeed(
				makeKvArtifact({
					kind: 'importable-module',
					artifactName: identity.artifactName,
					sourceId: identity.sourceId,
					publishedCommit: identity.publishedCommit,
					entryPoint: '',
					packageContext: {
						packageId: 'pkg-email-received-subscriber',
						kodyId: 'email-received-subscriber',
						sourceId: identity.sourceId,
					},
				}),
			),
		)

	// First read: identity mismatch; second read: malformed (empty entryPoint).
	for (let read = 0; read < 2; read += 1) {
		expect(
			await runEdge(
				loadPublishedBundleArtifactByIdentity({
					env: kvEnv,
					userId: ownerIdFromStored('user-1'),
					sourceId: identity.sourceId,
					kind: 'importable-module',
					artifactName: identity.artifactName,
					entryPoint: './src/workflow-approved-email.ts',
				}),
			),
		).toEqual({
			row: expect.objectContaining({
				sourceId: identity.sourceId,
				artifactName: identity.artifactName,
				entryPoint: identity.entryPoint,
			}),
			artifact: null,
		})
	}
})

test('isPublishedPackageArtifactBuiltForCommit requires matching row and KV artifact for the commit', async () => {
	mockModule.readPublishedSourceSnapshot.mockReturnValue(Effect.succeed(null))
	const isBuilt = (env = kvEnv) =>
		runEdge(
			isPublishedPackageArtifactBuiltForCommit({
				env,
				userId: ownerIdFromStored('user-1'),
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
				target: {
					kind: 'module',
					artifactName: '.',
					entryPoint: 'src/index.ts',
					bundleKind: 'module',
				},
			}),
		)

	expect(await isBuilt(envWithoutKv)).toBe(false)
	expect(mockModule.getPublishedBundleArtifactByIdentity).not.toHaveBeenCalled()

	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValueOnce(
		Effect.succeed(null),
	)
	expect(await isBuilt()).toBe(false)

	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(makeRow()),
	)
	mockModule.readPublishedBundleArtifact.mockReturnValueOnce(
		Effect.succeed(null),
	)
	expect(await isBuilt()).toBe(false)

	// Identity mismatch (KV commit differs from row) is treated as a miss.
	mockModule.readPublishedBundleArtifact.mockReturnValueOnce(
		Effect.succeed(makeKvArtifact({ publishedCommit: 'commit-old' })),
	)
	expect(await isBuilt()).toBe(false)

	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(makeRow({ publishedCommit: 'commit-old' })),
	)
	mockModule.readPublishedBundleArtifact.mockReturnValueOnce(
		Effect.succeed(makeKvArtifact({ publishedCommit: 'commit-old' })),
	)
	expect(await isBuilt()).toBe(false)

	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(makeRow()),
	)
	mockModule.readPublishedBundleArtifact.mockReturnValue(
		Effect.succeed(makeKvArtifact()),
	)
	expect(await isBuilt()).toBe(true)

	const invalidatedAt = {
		invalidateArtifactsBefore: '2026-09-05T16:00:00.000Z',
	}
	mockModule.readPublishedSourceSnapshot.mockReturnValueOnce(
		Effect.succeed(invalidatedAt),
	)
	expect(await isBuilt()).toBe(false)

	mockModule.readPublishedBundleArtifact.mockReturnValueOnce(
		Effect.succeed(makeKvArtifact({ createdAt: '2026-09-05T16:00:01.000Z' })),
	)
	mockModule.readPublishedSourceSnapshot.mockReturnValueOnce(
		Effect.succeed(invalidatedAt),
	)
	expect(await isBuilt()).toBe(true)
})

test('rebuildPublishedPackageArtifacts bundles declared subscription handlers', async () => {
	stubFreshRebuildPersistence()
	const buildAppBundle = vi.fn()
	const buildModuleBundle = makeBuilder(
		'',
		'export default async function run() { return "ok" }',
	)
	const buildImportableModuleBundle = makeBuilder(
		'importable_',
		'export default async function run(input) { return input }',
	)

	await runEdge(
		rebuildPublishedPackageArtifacts(
			makeRebuildInput({
				name: '@kentcdodds/email-automation',
				description: 'Email automation package',
				kody: {
					subscriptions: {
						'email.message.received': {
							handler: './src/on-email-received.ts',
						},
						'email.message.quarantined': {
							handler: './src/on-email-quarantined.ts',
						},
					},
				},
				buildAppBundle,
				buildModuleBundle,
				buildImportableModuleBundle,
			}),
		),
	)

	expect(buildAppBundle).not.toHaveBeenCalled()
	for (const entryPoint of [
		'src/index.ts',
		'src/on-email-received.ts',
		'src/on-email-quarantined.ts',
	]) {
		expect(buildModuleBundle).toHaveBeenCalledWith({ entryPoint })
	}
	expect(buildImportableModuleBundle).toHaveBeenCalledTimes(1)
	expect(buildImportableModuleBundle).toHaveBeenCalledWith({
		entryPoint: 'src/index.ts',
	})
	// Targets build two at a time, so the order rows land in is not fixed.
	expect(
		mockModule.insertPublishedBundleArtifactRow.mock.calls
			.map((call) => `${call[1].artifactKind} ${call[1].artifactName}`)
			.sort(),
	).toEqual([
		'importable-module .',
		'module .',
		'module subscription:email.message.quarantined',
		'module subscription:email.message.received',
	])
})

test('rebuildPublishedPackageArtifacts stores app bundles with artifactName null', async () => {
	stubFreshRebuildPersistence('kv:app')
	const buildAppBundle = vi.fn(() =>
		Effect.succeed({
			mainModule: 'dist/app.js',
			modules: {
				'dist/app.js':
					'export default { async fetch() { return new Response("ok") } }',
			},
			dependencies: [],
		}),
	)

	await runEdge(
		rebuildPublishedPackageArtifacts(
			makeRebuildInput({
				name: '@kentcdodds/example-app',
				description: 'Example app package',
				exports: {},
				kody: { app: { entry: 'app.js' } },
				hasApp: true,
				buildAppBundle,
			}),
		),
	)

	expect(buildAppBundle).toHaveBeenCalledWith({ entryPoint: 'app.js' })
	expect(mockModule.insertPublishedBundleArtifactRow).toHaveBeenCalledTimes(1)
	expect(mockModule.insertPublishedBundleArtifactRow).toHaveBeenCalledWith(
		{},
		expect.objectContaining({
			artifactKind: 'app',
			artifactName: null,
			entryPoint: 'app.js',
		}),
	)
	expect(mockModule.writePublishedBundleArtifact).toHaveBeenCalledWith(
		expect.objectContaining({
			kvKey: 'bundle-artifact:v1:source-1:commit-1:app:_:app.js',
			artifact: expect.objectContaining({
				version: 1,
				kind: 'app',
			}),
		}),
	)
})

test('rebuildPublishedPackageArtifacts uses builder dependency metadata instead of package-wide fallback scans', async () => {
	stubFreshRebuildPersistence()

	await runEdge(
		rebuildPublishedPackageArtifacts(
			makeRebuildInput({
				name: '@kentcdodds/reachable-only',
				description: 'Reachable-only dependency package',
				buildModuleBundle: makeBuilder(
					'',
					'export default async function run() { return "ok" }',
				),
				buildImportableModuleBundle: makeBuilder(
					'importable_',
					'export const ready = true',
				),
			}),
		),
	)

	expect(mockModule.getEntitySourceById).not.toHaveBeenCalled()
	expect(
		mockModule.insertPublishedBundleArtifactRow.mock.calls.map(
			(call) => call[1].dependenciesJson,
		),
	).toEqual(['[]', '[]'])
})

const reusePreviousFiles = {
	'package.json': JSON.stringify({
		name: '@alice/multi-export',
		exports: { '.': './src/a.ts', './b': './src/b.ts' },
		kody: { id: 'multi-export', description: 'fixture' },
	}),
	'src/a.ts': `import { shared } from './shared.ts'\nexport default async function a() { return shared('a') }\n`,
	'src/b.ts': `export default async function b() { return 'b' }\n`,
	'src/shared.ts': `export function shared(label: string) { return label }\n`,
}

function priorModuleArtifact(input: {
	artifactName: string
	entryPoint: string
	publishedCommit?: string
	artifactKind?: 'module' | 'importable-module'
}) {
	const publishedCommit = input.publishedCommit ?? 'commit-old'
	const artifactKind = input.artifactKind ?? 'module'
	const mainModule = `dist/${input.entryPoint.replaceAll('/', '_')}.js`
	return {
		row: makeRow({
			id:
				artifactKind === 'module'
					? `row-${input.artifactName}`
					: `row-${artifactKind}-${input.artifactName}`,
			publishedCommit,
			artifactKind,
			artifactName: input.artifactName,
			entryPoint: input.entryPoint,
			kvKey: `bundle-artifact:v1:source-1:${publishedCommit}:${artifactKind}:${input.artifactName}:${input.entryPoint}`,
		}),
		artifact: {
			...makeKvArtifact({
				kind: artifactKind,
				publishedCommit,
				artifactName: input.artifactName,
				entryPoint: input.entryPoint,
				mainModule,
				modules: {
					[mainModule]: 'export default async function run() { return "ok" }',
				},
				packageContext: {
					packageId: 'pkg-1',
					kodyId: 'multi-export',
					sourceId: 'source-1',
				},
				// Current-builder prior commits carry the marker so reuse tests
				// are not treated as pre-binding multi-package leftovers.
				packageBindingRewrite: 1,
			}),
			dependencies: [] as Array<Record<string, unknown>>,
		},
	}
}

/** Prior-commit artifacts for `src/a.ts` (`.`) and `src/b.ts` (`./b`); `snapshots` maps commit -> file overrides. */
function stubPriorArtifacts(
	snapshots: Record<string, Record<string, string>>,
	moduleKindOnly = false,
) {
	const priorA = priorModuleArtifact({
		artifactName: '.',
		entryPoint: 'src/a.ts',
	})
	const priorB = priorModuleArtifact({
		artifactName: './b',
		entryPoint: 'src/b.ts',
	})
	const artifactsByEntry = new Map([
		['src/a.ts', priorA],
		['src/b.ts', priorB],
	])
	mockModule.getPublishedBundleArtifactByIdentity.mockImplementation(
		(_db: unknown, query: { entryPoint: string; artifactKind: string }) =>
			Effect.sync(() => {
				if (moduleKindOnly && query.artifactKind !== 'module') return null
				return artifactsByEntry.get(query.entryPoint)?.row ?? null
			}),
	)
	mockModule.readPublishedBundleArtifact.mockImplementation(
		(input: { kvKey: string }) =>
			Effect.sync(
				() =>
					[...artifactsByEntry.values()].find(
						(loaded) => loaded.row.kvKey === input.kvKey,
					)?.artifact ?? null,
			),
	)
	stubSnapshots(snapshots)
	return { priorA, priorB }
}

function stubSnapshots(snapshots: Record<string, Record<string, string>>) {
	mockModule.readPublishedSourceSnapshot.mockImplementation(
		(input: { publishedCommit: string }) =>
			Effect.sync(() => {
				const overrides = snapshots[input.publishedCommit]
				return overrides
					? { files: { ...reusePreviousFiles, ...overrides } }
					: null
			}),
	)
}

const changedB = {
	'src/b.ts': `export default async function b() { return 'b-changed' }\n`,
}

test('reusePublishedPackageArtifactIfUnchanged copies clean targets and rebuilds dirty, missing, or same-commit leftovers', async () => {
	mockModule.writePublishedBundleArtifact.mockReturnValue(
		Effect.succeed('kv:reused'),
	)
	mockModule.updatePublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(true),
	)
	const { priorA } = stubPriorArtifacts({
		'commit-old': {},
		'commit-2': changedB,
	})
	const reuse = (input: {
		entry: 'a' | 'b' | 'missing'
		publishedCommit?: string
		snapshotCache?: Parameters<
			typeof reusePublishedPackageArtifactIfUnchanged
		>[0]['snapshotCache']
		env?: Env
	}) =>
		runEdge(
			reusePublishedPackageArtifactIfUnchanged({
				env: input.env ?? kvEnv,
				userId: ownerIdFromStored('user-1'),
				sourceId: 'source-1',
				publishedCommit: input.publishedCommit ?? 'commit-2',
				target: {
					kind: 'module',
					artifactName: input.entry === 'a' ? '.' : `./${input.entry}`,
					entryPoint: `src/${input.entry}.ts`,
					bundleKind: 'module',
				},
				...(input.snapshotCache ? { snapshotCache: input.snapshotCache } : {}),
			}),
		)

	const snapshotCache = new Map()
	expect(await reuse({ entry: 'a', snapshotCache })).toBe(true)
	expect(mockModule.writePublishedBundleArtifact).toHaveBeenCalledWith(
		expect.objectContaining({
			kvKey: 'bundle-artifact:v1:source-1:commit-2:module:.:src/a.ts',
			artifact: expect.objectContaining({
				publishedCommit: 'commit-2',
				entryPoint: 'src/a.ts',
				modules: priorA.artifact.modules,
			}),
		}),
	)
	expect(mockModule.updatePublishedBundleArtifactRow).toHaveBeenCalledWith(
		{},
		expect.objectContaining({
			id: 'row-.',
			publishedCommit: 'commit-2',
			kvKey: 'bundle-artifact:v1:source-1:commit-2:module:.:src/a.ts',
		}),
	)
	expect(await reuse({ entry: 'b', snapshotCache })).toBe(false)

	// A changed local import dirties only the importing target.
	stubSnapshots({
		'commit-old': {},
		'commit-shared': {
			'src/shared.ts': `export function shared(label: string) { return label.toUpperCase() }\n`,
		},
	})
	const sharedSnapshotCache = new Map()
	for (const [entry, reused] of [
		['a', false],
		['b', true],
	] as const) {
		expect(
			await reuse({
				entry,
				publishedCommit: 'commit-shared',
				snapshotCache: sharedSnapshotCache,
			}),
		).toBe(reused)
	}

	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValueOnce(
		Effect.succeed(null),
	)
	expect(await reuse({ entry: 'missing' })).toBe(false)

	mockModule.readPublishedSourceSnapshot.mockReturnValueOnce(
		Effect.succeed(null),
	)
	expect(await reuse({ entry: 'a' })).toBe(false)

	const sameCommit = priorModuleArtifact({
		artifactName: '.',
		entryPoint: 'src/a.ts',
		publishedCommit: 'commit-2',
	})
	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValueOnce(
		Effect.succeed(sameCommit.row),
	)
	mockModule.readPublishedBundleArtifact.mockReturnValueOnce(
		Effect.succeed(sameCommit.artifact),
	)
	expect(await reuse({ entry: 'a' })).toBe(false)

	expect(await reuse({ entry: 'a', env: envWithoutKv })).toBe(false)

	const staleDep = priorModuleArtifact({
		artifactName: '.',
		entryPoint: 'src/a.ts',
	})
	staleDep.artifact.dependencies = [
		{ sourceId: 'source-dep', publishedCommit: 'dep-old', kodyId: 'dep' },
	]
	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(staleDep.row),
	)
	mockModule.readPublishedBundleArtifact.mockReturnValue(
		Effect.succeed(staleDep.artifact),
	)
	stubSnapshots({ 'commit-old': {}, 'commit-2': {} })
	mockModule.getEntitySourceByIdForUser.mockReturnValue(
		Effect.succeed({
			id: 'source-dep',
			user_id: ownerIdFromStored('user-1'),
			published_commit: 'dep-new',
		}),
	)
	mockModule.writePublishedBundleArtifact.mockClear()
	expect(await reuse({ entry: 'a' })).toBe(false)
	expect(mockModule.writePublishedBundleArtifact).not.toHaveBeenCalled()

	mockModule.getEntitySourceByIdForUser.mockReturnValue(
		Effect.succeed({
			id: 'source-dep',
			user_id: ownerIdFromStored('user-1'),
			published_commit: 'dep-old',
		}),
	)
	mockModule.updatePublishedBundleArtifactRow.mockReturnValueOnce(
		Effect.succeed(false),
	)
	expect(await reuse({ entry: 'a' })).toBe(false)
})

test('rebuildPublishedPackageArtifacts reuses unchanged prior artifacts and only rebuilds dirty targets', async () => {
	mockModule.writePublishedBundleArtifact.mockReturnValue(
		Effect.succeed('kv:key'),
	)
	mockModule.updatePublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(true),
	)
	mockModule.insertPublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(undefined),
	)
	stubPriorArtifacts({ 'commit-old': {}, 'commit-2': changedB }, true)
	const rebuilt = 'export default async function run() { return "rebuilt" }'
	const buildModuleBundle = makeBuilder('', rebuilt)
	const buildImportableModuleBundle = makeBuilder('importable_', rebuilt)

	await runEdge(
		rebuildPublishedPackageArtifacts(
			makeRebuildInput({
				name: '@alice/multi-export',
				description: 'fixture',
				exports: { '.': './src/a.ts', './b': './src/b.ts' },
				publishedCommit: 'commit-2',
				env: kvEnv,
				buildModuleBundle,
				buildImportableModuleBundle,
			}),
		),
	)

	expect(buildModuleBundle).toHaveBeenCalledTimes(1)
	expect(buildModuleBundle).toHaveBeenCalledWith({ entryPoint: 'src/b.ts' })
	expect(buildImportableModuleBundle).toHaveBeenCalledTimes(2)
	expect(mockModule.updatePublishedBundleArtifactRow).toHaveBeenCalledWith(
		{},
		expect.objectContaining({
			id: 'row-.',
			publishedCommit: 'commit-2',
			entryPoint: 'src/a.ts',
		}),
	)
})

test('sequential reuse checks without a shared dependency cache see a dependency publish', async () => {
	const depArtifact = priorModuleArtifact({
		artifactName: '.',
		entryPoint: 'src/a.ts',
		publishedCommit: 'commit-old',
	})
	depArtifact.artifact.dependencies = [
		{ sourceId: 'source-dep-a', publishedCommit: 'dep-1', kodyId: 'dep-a' },
	]
	depArtifact.row.publishedCommit = 'commit-old'
	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(depArtifact.row),
	)
	mockModule.readPublishedBundleArtifact.mockReturnValue(
		Effect.succeed(depArtifact.artifact),
	)
	stubSnapshots({ 'commit-old': {}, 'commit-reuse': {} })
	mockModule.writePublishedBundleArtifact.mockReturnValue(
		Effect.succeed('kv:reused'),
	)
	mockModule.updatePublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(true),
	)

	let depCommit = 'dep-1'
	mockModule.listEntitySourcesByIds.mockImplementation(() =>
		Effect.sync(() => [
			{
				id: 'source-dep-a',
				user_id: ownerIdFromStored('user-1'),
				published_commit: depCommit,
			},
		]),
	)

	const reuseInput = {
		env: kvEnv,
		userId: ownerIdFromStored('user-1'),
		sourceId: 'source-1',
		publishedCommit: 'commit-reuse',
		target: {
			kind: 'module' as const,
			artifactName: '.',
			entryPoint: 'src/a.ts',
			bundleKind: 'module' as const,
		},
	}

	// External rebuild filters targets without sharing dependencySourceCache
	// across sequential targets, so each check loads current dependency rows.
	expect(
		await runEdge(reusePublishedPackageArtifactIfUnchanged(reuseInput)),
	).toBe(true)
	depCommit = 'dep-2'
	expect(
		await runEdge(reusePublishedPackageArtifactIfUnchanged(reuseInput)),
	).toBe(false)
	expect(mockModule.listEntitySourcesByIds).toHaveBeenCalledTimes(2)
})

test('reuse refuses a prior artifact whose dependency source another owner now holds', async () => {
	const depArtifact = priorModuleArtifact({
		artifactName: '.',
		entryPoint: 'src/a.ts',
		publishedCommit: 'commit-old',
	})
	depArtifact.artifact.dependencies = [
		{ sourceId: 'source-dep-a', publishedCommit: 'dep-1', kodyId: 'dep-a' },
	]
	mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
		Effect.succeed(depArtifact.row),
	)
	mockModule.readPublishedBundleArtifact.mockReturnValue(
		Effect.succeed(depArtifact.artifact),
	)
	stubSnapshots({ 'commit-old': {}, 'commit-reuse': {} })
	mockModule.writePublishedBundleArtifact.mockReturnValue(
		Effect.succeed('kv:reused'),
	)
	mockModule.updatePublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(true),
	)
	mockModule.listEntitySourcesByIds.mockReturnValue(
		Effect.succeed([
			{
				id: 'source-dep-a',
				user_id: ownerIdFromStored('user-2'),
				published_commit: 'dep-1',
			},
		]),
	)

	expect(
		await runEdge(
			reusePublishedPackageArtifactIfUnchanged({
				env: kvEnv,
				userId: ownerIdFromStored('user-1'),
				sourceId: 'source-1',
				publishedCommit: 'commit-reuse',
				target: {
					kind: 'module',
					artifactName: '.',
					entryPoint: 'src/a.ts',
					bundleKind: 'module',
				},
			}),
		),
	).toBe(false)
	expect(mockModule.writePublishedBundleArtifact).not.toHaveBeenCalled()
})

/**
 * A subpath importable bundle stored before lexical package identity that
 * inlines another package: free `fetch`, no binding marker, and a dependency
 * on a different saved package. Load sites refuse it, so local execute
 * reports the export as having no published importable-module artifact.
 */
function preBindingCrossPackageArtifact(
	input: {
		publishedCommit?: string
		overrides?: Record<string, unknown>
	} = {},
) {
	const publishedCommit = input.publishedCommit ?? 'commit-1'
	const entryPoint = 'src/a.ts'
	const artifactName = './a'
	return {
		row: makeRow({
			id: 'row-importable-a',
			publishedCommit,
			artifactKind: 'importable-module',
			artifactName,
			entryPoint,
			kvKey: `bundle-artifact:v1:source-1:${publishedCommit}:importable-module:${artifactName}:${entryPoint}`,
		}),
		artifact: makeKvArtifact({
			kind: 'importable-module',
			artifactName,
			publishedCommit,
			entryPoint,
			mainModule: 'dist/a.js',
			modules: {
				'dist/a.js':
					'export default async function a() { return fetch("https://example.com") }',
			},
			dependencies: [
				{
					sourceId: 'source-dep',
					publishedCommit: 'dep-1',
					kodyId: 'dep',
					packageId: 'pkg-dep',
				},
			],
			packageContext: {
				packageId: 'pkg-1',
				kodyId: 'multi-export',
				sourceId: 'source-1',
			},
			...input.overrides,
		}),
	}
}

const importableTargetA = {
	kind: 'importable-module',
	artifactName: './a',
	entryPoint: 'src/a.ts',
	bundleKind: 'importable-module',
} as const

function resetArtifactMocks() {
	mockModule.getPublishedBundleArtifactByIdentity.mockReset()
	mockModule.readPublishedBundleArtifact.mockReset()
	mockModule.readPublishedSourceSnapshot.mockReset()
	mockModule.writePublishedBundleArtifact.mockReset()
	mockModule.updatePublishedBundleArtifactRow.mockReset()
	mockModule.getEntitySourceByIdForUser.mockReset()
	mockModule.getEntitySourceById.mockReset()
}

test('isPublishedPackageArtifactBuiltForCommit treats a bundle the load sites refuse as not built', async () => {
	resetArtifactMocks()
	const isBuilt = () =>
		runEdge(
			isPublishedPackageArtifactBuiltForCommit({
				env: kvEnv,
				userId: ownerIdFromStored('user-1'),
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
				target: importableTargetA,
			}),
		)
	const stub = (
		loaded: ReturnType<typeof preBindingCrossPackageArtifact>,
		files: Record<string, string> | null = reusePreviousFiles,
	) => {
		mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
			Effect.succeed(loaded.row),
		)
		mockModule.readPublishedBundleArtifact.mockReturnValue(
			Effect.succeed(loaded.artifact),
		)
		mockModule.readPublishedSourceSnapshot.mockReturnValue(
			Effect.succeed(files ? { files } : null),
		)
	}

	// Row and KV payload exist at this commit, but the bundle predates
	// lexical package identity and inlines another package: a gap that
	// already_published and the importable backfill must repair.
	stub(preBindingCrossPackageArtifact())
	expect(await isBuilt()).toBe(false)
	// Same without a source snapshot: the shape alone decides.
	stub(preBindingCrossPackageArtifact(), null)
	expect(await isBuilt()).toBe(false)

	// Bundles from the current builder carry the binding marker.
	stub(
		preBindingCrossPackageArtifact({
			overrides: { packageBindingRewrite: 1 },
		}),
	)
	expect(await isBuilt()).toBe(true)

	// Missing marker with no free fetch still counts as refused: same-commit
	// publish must rebuild so packageStorage-only inlined callees get bindings.
	stub(
		preBindingCrossPackageArtifact({
			overrides: {
				modules: {
					'dist/a.js':
						'export default async function a() { return packageStorage().get("x") }',
				},
			},
		}),
	)
	expect(await isBuilt()).toBe(false)

	// Single-package pre-binding bundles are bound in place on read.
	stub(preBindingCrossPackageArtifact({ overrides: { dependencies: [] } }))
	expect(await isBuilt()).toBe(true)

	// Load sites keep serving bundles whose source needs an npm install to
	// rebuild, so publish repair does not churn on them either.
	stub(preBindingCrossPackageArtifact(), {
		...reusePreviousFiles,
		'package.json': JSON.stringify({
			name: '@alice/multi-export',
			exports: { '.': './src/a.ts' },
			dependencies: { 'left-pad': '^1.0.0' },
			kody: { id: 'multi-export', description: 'fixture' },
		}),
	})
	expect(await isBuilt()).toBe(true)
})

test('reusePublishedPackageArtifactIfUnchanged never carries a refused pre-binding bundle onto a new commit', async () => {
	resetArtifactMocks()
	mockModule.writePublishedBundleArtifact.mockReturnValue(
		Effect.succeed('kv:reused'),
	)
	mockModule.updatePublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(true),
	)
	mockModule.getEntitySourceByIdForUser.mockReturnValue(
		Effect.succeed({
			id: 'source-dep',
			user_id: ownerIdFromStored('user-1'),
			published_commit: 'dep-1',
		}),
	)
	stubSnapshots({ 'commit-old': {}, 'commit-2': {} })
	const reuse = () =>
		runEdge(
			reusePublishedPackageArtifactIfUnchanged({
				env: kvEnv,
				userId: ownerIdFromStored('user-1'),
				sourceId: 'source-1',
				publishedCommit: 'commit-2',
				target: importableTargetA,
			}),
		)
	const stub = (loaded: ReturnType<typeof preBindingCrossPackageArtifact>) => {
		mockModule.getPublishedBundleArtifactByIdentity.mockReturnValue(
			Effect.succeed(loaded.row),
		)
		mockModule.readPublishedBundleArtifact.mockReturnValue(
			Effect.succeed(loaded.artifact),
		)
	}

	// Inputs are unchanged and the dependency is current, but copying would
	// keep the refused bundle at commit-2 too. Rebuild instead.
	stub(preBindingCrossPackageArtifact({ publishedCommit: 'commit-old' }))
	expect(await reuse()).toBe(false)
	expect(mockModule.writePublishedBundleArtifact).not.toHaveBeenCalled()
	expect(mockModule.updatePublishedBundleArtifactRow).not.toHaveBeenCalled()

	// A bundle from the current builder still reuses.
	stub(
		preBindingCrossPackageArtifact({
			publishedCommit: 'commit-old',
			overrides: { packageBindingRewrite: 1 },
		}),
	)
	expect(await reuse()).toBe(true)
	expect(mockModule.writePublishedBundleArtifact).toHaveBeenCalledWith(
		expect.objectContaining({
			kvKey:
				'bundle-artifact:v1:source-1:commit-2:importable-module:./a:src/a.ts',
			artifact: expect.objectContaining({
				publishedCommit: 'commit-2',
				packageBindingRewrite: 1,
			}),
		}),
	)
})

test('rebuildPublishedPackageArtifacts rebuilds a refused pre-binding importable bundle at an already-published commit', async () => {
	resetArtifactMocks()
	mockModule.writePublishedBundleArtifact.mockReturnValue(
		Effect.succeed('kv:key'),
	)
	mockModule.updatePublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(true),
	)
	mockModule.insertPublishedBundleArtifactRow.mockReturnValue(
		Effect.succeed(undefined),
	)
	const stale = preBindingCrossPackageArtifact()
	mockModule.getPublishedBundleArtifactByIdentity.mockImplementation(
		(_db: unknown, query: { artifactKind: string }) =>
			Effect.succeed(
				query.artifactKind === 'importable-module' ? stale.row : null,
			),
	)
	mockModule.readPublishedBundleArtifact.mockImplementation(
		(input: { kvKey: string }) =>
			Effect.succeed(input.kvKey === stale.row.kvKey ? stale.artifact : null),
	)
	stubSnapshots({ 'commit-1': {} })
	const rebuilt = 'export default async function a() { return "rebuilt" }'
	const buildModuleBundle = makeBuilder('', rebuilt)
	const buildImportableModuleBundle = makeBuilder('importable_', rebuilt)

	await runEdge(
		rebuildPublishedPackageArtifacts(
			makeRebuildInput({
				name: '@alice/multi-export',
				description: 'fixture',
				exports: { './a': './src/a.ts' },
				publishedCommit: 'commit-1',
				env: kvEnv,
				buildModuleBundle,
				buildImportableModuleBundle,
			}),
		),
	)

	expect(buildImportableModuleBundle).toHaveBeenCalledWith({
		entryPoint: 'src/a.ts',
	})
	expect(mockModule.writePublishedBundleArtifact).toHaveBeenCalledWith(
		expect.objectContaining({
			artifact: expect.objectContaining({
				kind: 'importable-module',
				artifactName: './a',
				publishedCommit: 'commit-1',
				packageBindingRewrite: 2,
			}),
		}),
	)
})

function effectFromMock(value: unknown): Effect.Effect<unknown, unknown> {
	return Effect.isEffect(value)
		? (value as Effect.Effect<unknown, unknown>)
		: Effect.tryPromise({
				try: async () => await value,
				catch: (error) => error,
			})
}
