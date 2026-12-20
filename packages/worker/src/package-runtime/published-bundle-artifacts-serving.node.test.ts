import {
	servingArtifactCommitForSource,
	toServingSourceView,
} from '#worker/repo/serving-commit.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	advanceEntitySourceServingCommit,
	getEntitySourceById,
	updateEntitySource,
} from '#worker/repo/entity-sources.ts'
import {
	createBundleArtifactsKv,
	createDatabase,
	insertPublishedEntitySource,
} from '#worker/test-support/jobs-service.ts'
import {
	loadPublishedBundleArtifactByIdentity,
	loadPublishedPackageAppWorkerTemplate,
	persistPublishedBundleArtifact,
	prefetchPublishedPackageAppTemplateIndex,
	rebuildPublishedPackageArtifacts,
} from './published-bundle-artifacts.ts'
import {
	buildPackageAppClientPointerKvKey,
	readPublishedBundleArtifact,
	readRawPackageAppWorkerTemplate,
	writePublishedBundleArtifact,
	writePublishedSourceSnapshot,
} from './published-runtime-artifacts.ts'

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

const userId = ownerIdFromStored('user-serving')
const sourceId = 'source-serving'
const packageId = 'pkg-serving'
const kodyId = 'serving'
const manifestJson = {
	name: '@kody/serving',
	exports: { '.': './src/index.ts' },
	kody: {
		id: kodyId,
		description: 'Serves one complete build at a time',
		jobs: {
			nightly: {
				entry: './src/job.ts',
				schedule: { type: 'interval', every: '1h' },
			},
		},
	},
}

function packageFiles(commit: string) {
	return {
		'package.json': JSON.stringify(manifestJson),
		'src/index.ts': `export const commit = "${commit}"`,
		'src/job.ts': `export default async () => "${commit}"`,
	}
}

function bundleFor(commit: string) {
	return async () => ({
		mainModule: 'dist/entry.js',
		modules: { 'dist/entry.js': `export const bundle = "bundle-${commit}"` },
		dependencies: [],
	})
}

async function setUp() {
	const db = createDatabase()
	const kv = createBundleArtifactsKv()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
	await insertPublishedEntitySource({
		db,
		userId,
		sourceId,
		entityKind: 'package',
		entityId: packageId,
		publishedCommit: 'commit-1',
		kv,
		files: packageFiles('commit-1'),
	})
	const source = async () => {
		const row = await getEntitySourceById(db, sourceId)
		if (!row) throw new Error('Expected source row.')
		return row
	}
	const rebuild = async (input: {
		module: () => Promise<unknown>
		importable: () => Promise<unknown>
	}) =>
		await rebuildPublishedPackageArtifacts({
			env,
			userId,
			source: await source(),
			savedPackage: { id: packageId, kodyId, sourceId } as SavedPackageRecord,
			manifest: parseAuthoredPackageJson({
				content: JSON.stringify(manifestJson),
			}),
			buildAppBundle: bundleFor('unused'),
			buildAppClientBundle: bundleFor('unused'),
			buildModuleBundle: input.module as never,
			buildImportableModuleBundle: input.importable as never,
		})
	/** Finalize moves `published_commit` before publish builds the targets. */
	const publish = async (commit: string) => {
		await updateEntitySource(db, {
			id: sourceId,
			userId,
			publishedCommit: commit,
		})
		await writePublishedSourceSnapshot({
			env,
			source: await source(),
			files: packageFiles(commit),
		})
	}
	/** What a runtime reader (import, invoke, job) loads for each target. */
	const served = async () => {
		const view = toServingSourceView(await source())
		const load = async (
			kind: 'module' | 'importable-module' | 'job',
			artifactName: string,
			entryPoint: string,
		) => {
			const loaded = await loadPublishedBundleArtifactByIdentity({
				env,
				userId,
				sourceId,
				kind,
				artifactName,
				entryPoint,
				commit: view.published_commit,
			})
			return Object.values(loaded?.artifact?.modules ?? {}).join('')
		}
		return {
			commit: view.published_commit,
			module: await load('module', '.', 'src/index.ts'),
			importable: await load('importable-module', '.', 'src/index.ts'),
			job: await load('job', 'nightly', 'src/job.ts'),
		}
	}
	await rebuild({
		module: bundleFor('commit-1'),
		importable: bundleFor('commit-1'),
	})
	return { db, env, source, rebuild, publish, served }
}

const servingCommit1 = {
	commit: 'commit-1',
	module: expect.stringContaining('bundle-commit-1'),
	importable: expect.stringContaining('bundle-commit-1'),
	job: expect.stringContaining('bundle-commit-1'),
}

test('a delayed D1 write cannot replace an indexed D2 app bundle or its template', async () => {
	const { env, source } = await setUp()
	const identity = {
		env,
		userId,
		sourceId,
		kind: 'app' as const,
		entryPoint: 'src/app.ts',
	}
	const dependencies = (publishedCommit: string) => [
		{ sourceId: 'dependency', kodyId: 'dependency', publishedCommit },
	]
	const compiled = await bundleFor('same-root')()
	const linkedModule = `.__kody_linked__/artifacts/${'ab'.repeat(48)}/cd12/main.js`
	const linkedSource = 'export const dep = "D2"'
	const modules = {
		...compiled.modules,
		[linkedModule]: linkedSource,
	}
	await persistPublishedBundleArtifact({
		...identity,
		...compiled,
		modules,
		source: await source(),
		dependencies: dependencies('D2'),
		packageContext: null,
	})
	const read = () => loadPublishedBundleArtifactByIdentity(identity)
	const template = (prefetch = false) =>
		loadPublishedPackageAppWorkerTemplate({
			env,
			userId,
			sourceId,
			publishedCommit: 'commit-1',
			appEntry: identity.entryPoint,
			clientEntry: null,
			prefetchedIndex: prefetch
				? prefetchPublishedPackageAppTemplateIndex({
						env,
						userId,
						sourceId,
						publishedCommit: 'commit-1',
					})
				: undefined,
		})
	const current = await read()
	expect(current?.artifact?.dependencies).toEqual(dependencies('D2'))
	expect((await template()).app?.dependencies).toEqual(dependencies('D2'))
	expect((await template()).app?.modules[linkedModule]).toBe(linkedSource)
	expect((await template(true)).app?.modules[linkedModule]).toBe(linkedSource)
	if (!current?.artifact) throw new Error('Expected the D2 artifact.')

	// The late write changes the pin without changing the module digest.
	await writePublishedBundleArtifact({
		env,
		kvKey: current.row.kvKey,
		artifact: { ...current.artifact, dependencies: dependencies('D1') },
	})
	expect((await read())?.artifact).toBeNull()
	expect((await template()).app).toBeNull()
	expect((await template(true)).app).toBeNull()

	// An overwrite of module bytes alone is also rejected.
	const late = await bundleFor('late-D1')()
	await writePublishedBundleArtifact({
		env,
		kvKey: current.row.kvKey,
		artifact: {
			...current.artifact,
			...late,
			modules: { ...late.modules, [linkedModule]: linkedSource },
			dependencies: dependencies('D2'),
		},
	})
	expect((await read())?.artifact).toBeNull()
	expect((await template()).app).toBeNull()
	expect((await template(true)).app).toBeNull()
})

test('indexed app readers verify the stored digest before repairing legacy modules', async () => {
	const { env, source } = await setUp()
	const identity = {
		env,
		userId,
		sourceId,
		kind: 'app' as const,
		entryPoint: 'src/app.ts',
	}
	const mainModule = 'dist/entry.js'
	const kvKey = await persistPublishedBundleArtifact({
		...identity,
		source: await source(),
		mainModule,
		modules: {
			[mainModule]:
				'export const run = () => globalThis.fetch("https://example.com");',
		},
		dependencies: [],
		packageContext: { packageId, sourceId, kodyId },
	})
	if (!kvKey) throw new Error('Expected an indexed artifact key.')
	const stored = await readPublishedBundleArtifact({ env, kvKey })
	if (!stored) throw new Error('Expected an indexed artifact.')
	await writePublishedBundleArtifact({
		env,
		kvKey,
		artifact: { ...stored, packageBindingRewrite: 1 },
	})
	const indexed = await loadPublishedBundleArtifactByIdentity(identity)
	const template = await loadPublishedPackageAppWorkerTemplate({
		env,
		userId,
		sourceId,
		publishedCommit: 'commit-1',
		appEntry: identity.entryPoint,
		clientEntry: null,
	})
	for (const artifact of [indexed?.artifact, template.app]) {
		expect(artifact?.modules[mainModule]).toContain(
			'export const run = () => __kodyPreBindingGlobalReadFetch(',
		)
	}
})

test('a complete rebuild sets the serving pointer', async () => {
	const { source, served } = await setUp()

	expect((await source()).serving_commit).toBe('commit-1')
	expect(await served()).toEqual(servingCommit1)
})

test('while a publish builds, every reader keeps the previous build', async () => {
	const { source, publish, served } = await setUp()
	await publish('commit-2')

	expect((await source()).published_commit).toBe('commit-2')
	expect(await served()).toEqual(servingCommit1)
})

test('a failed rebuild keeps the previous build serving even for targets it saved', async () => {
	const { source, rebuild, publish, served } = await setUp()
	await publish('commit-2')

	await expect(
		rebuild({
			module: async () => {
				throw new Error('esbuild failed')
			},
			importable: bundleFor('commit-2'),
		}),
	).rejects.toThrow('esbuild failed')

	expect((await source()).serving_commit).toBe('commit-1')
	expect(await served()).toEqual(servingCommit1)
})

test('the serving pointer switches once every target for the new commit is saved', async () => {
	const { source, rebuild, publish, served } = await setUp()
	await publish('commit-2')
	await rebuild({
		module: bundleFor('commit-2'),
		importable: bundleFor('commit-2'),
	})

	expect((await source()).serving_commit).toBe('commit-2')
	expect(await served()).toEqual({
		commit: 'commit-2',
		module: expect.stringContaining('bundle-commit-2'),
		importable: expect.stringContaining('bundle-commit-2'),
		job: expect.stringContaining('bundle-commit-2'),
	})
})

test('the serving pointer only compare-and-sets to the current published commit', async () => {
	const { db, source, publish } = await setUp()
	await publish('commit-2')
	await publish('commit-3')

	await expect(
		advanceEntitySourceServingCommit(db, {
			id: sourceId,
			userId,
			commit: 'commit-2',
		}),
	).resolves.toBe(false)
	expect((await source()).serving_commit).toBe('commit-1')
	await expect(
		advanceEntitySourceServingCommit(db, {
			id: sourceId,
			userId,
			commit: 'commit-3',
		}),
	).resolves.toBe(true)
	expect((await source()).serving_commit).toBe('commit-3')
})

test('a source without a serving pointer keeps importing its newest saved build', async () => {
	const { env, source, publish } = await setUp()
	await publish('commit-2')
	// Migration 0245 leaves the pointer null when saved artifacts lag
	// `published_commit`, so no complete build exists at commit-2.
	const row = { ...(await source()), serving_commit: null }
	const importable = async (commit: string | null) => {
		const loaded = await loadPublishedBundleArtifactByIdentity({
			env,
			userId,
			sourceId,
			kind: 'importable-module',
			artifactName: '.',
			entryPoint: 'src/index.ts',
			commit,
		})
		return loaded?.artifact
			? Object.values(loaded.artifact.modules).join('')
			: null
	}

	expect(await importable(toServingSourceView(row).published_commit)).toBeNull()
	expect(servingArtifactCommitForSource(row)).toBeNull()
	expect(await importable(servingArtifactCommitForSource(row))).toContain(
		'bundle-commit-1',
	)
})

test('a cold app and its client share one owner-scoped index read and retain digest checks', async () => {
	const { env, source } = await setUp()
	for (const kind of ['app', 'app-client'] as const) {
		await persistPublishedBundleArtifact({
			env,
			userId,
			source: await source(),
			kind,
			entryPoint: kind + '.ts',
			packageContext: null,
			...(await bundleFor(kind)()),
		})
	}
	const template = (owner: string, prefetch = false, appEntry = 'app.ts') =>
		loadPublishedPackageAppWorkerTemplate({
			env,
			userId: owner,
			sourceId,
			publishedCommit: 'commit-1',
			appEntry,
			clientEntry: 'app-client.ts',
			prefetchedIndex: prefetch
				? prefetchPublishedPackageAppTemplateIndex({
						env,
						userId: owner,
						sourceId,
						publishedCommit: 'commit-1',
					})
				: undefined,
		})
	const prepare = vi.spyOn(env.APP_DB, 'prepare')
	try {
		const parts = await template(userId)
		expect(parts.app?.mainModule).toBe('dist/entry.js')
		expect(parts.client?.mainModule).toBe('dist/entry.js')
		expect(
			prepare.mock.calls.filter(([sql]) =>
				sql.includes('FROM published_bundle_artifacts'),
			),
		).toHaveLength(1)
		expect(await template('other-owner')).toMatchObject({
			app: null,
			client: undefined,
		})
		const prefetched = await template(userId, true)
		expect(prefetched).toEqual(parts)
		expect(await template('other-owner', true)).toMatchObject({
			app: null,
			client: undefined,
		})
		expect((await template(userId, true, 'other-app.ts')).app).toBeNull()
		const current = await loadPublishedBundleArtifactByIdentity({
			env,
			userId,
			sourceId,
			kind: 'app-client',
			entryPoint: 'app-client.ts',
		})
		if (!current?.artifact) throw new Error('Missing client artifact')
		await writePublishedBundleArtifact({
			env,
			kvKey: current.row.kvKey,
			artifact: { ...current.artifact, ...(await bundleFor('overwritten')()) },
		})
		const stale = await template(userId)
		expect(stale.client).toBeUndefined()
		expect((await template(userId, true)).client).toBeUndefined()
		expect(stale.app?.mainModule).toBe('dist/entry.js')
	} finally {
		prepare.mockRestore()
	}
})

test('the app index and indexed client hydrate before a pending server template', async () => {
	const { env, source } = await setUp()
	const identity = { env, userId, sourceId, publishedCommit: 'commit-1' }
	const save = async (kind: 'app' | 'app-client') =>
		persistPublishedBundleArtifact({
			...identity,
			source: await source(),
			kind,
			entryPoint: kind + '.ts',
			packageContext: null,
			...(await bundleFor(kind)()),
		})
	await save('app')
	const clientKey = await save('app-client')
	if (!clientKey) throw new Error('Missing client artifact key')
	const raw = await readRawPackageAppWorkerTemplate(identity)
	const rawApp = Promise.withResolvers<unknown>()
	const prepare = vi.spyOn(env.APP_DB, 'prepare')
	const get = vi.spyOn(env.BUNDLE_ARTIFACTS_KV, 'get')
	const pending = loadPublishedPackageAppWorkerTemplate({
		...identity,
		appEntry: 'app.ts',
		clientEntry: 'app-client.ts',
		rawApp: rawApp.promise,
	})
	try {
		await vi.waitFor(() =>
			expect(get.mock.calls.map(([key]) => key)).toContain(clientKey),
		)
		expect(
			prepare.mock.calls.filter(([sql]) =>
				sql.includes('FROM published_bundle_artifacts'),
			),
		).toHaveLength(1)
	} finally {
		rawApp.resolve(raw)
		prepare.mockRestore()
		get.mockRestore()
	}
	await expect(pending).resolves.toMatchObject({
		app: { mainModule: 'dist/entry.js' },
		client: { mainModule: 'dist/entry.js' },
	})
})

test('a missing server template falls back with a client pointer and a pending index', async () => {
	const { env, source } = await setUp()
	const identity = { env, userId, sourceId, publishedCommit: 'commit-1' }
	await persistPublishedBundleArtifact({
		...identity,
		source: await source(),
		kind: 'app-client',
		entryPoint: 'app-client.ts',
		packageContext: null,
		...(await bundleFor('app-client')()),
	})
	const releaseIndex = Promise.withResolvers<void>()
	const originalPrepare = env.APP_DB.prepare.bind(env.APP_DB)
	const prepare = vi.spyOn(env.APP_DB, 'prepare').mockImplementation((sql) => {
		const statement = originalPrepare(sql)
		const originalBind = statement.bind.bind(statement)
		vi.spyOn(statement, 'bind').mockImplementation((...params) => {
			const bound = originalBind(...params)
			const originalAll = bound.all.bind(bound)
			vi.spyOn(bound, 'all').mockImplementation(async () => {
				await releaseIndex.promise
				return await originalAll<never>()
			})
			return bound
		})
		return statement
	})
	const get = vi.spyOn(env.BUNDLE_ARTIFACTS_KV, 'get')
	try {
		const fallback = vi.fn()
		const pending = loadPublishedPackageAppWorkerTemplate({
			...identity,
			appEntry: 'app.ts',
			clientEntry: 'app-client.ts',
		}).then(fallback)
		await vi.waitFor(() =>
			expect(fallback).toHaveBeenCalledWith({ app: null, client: undefined }),
		)
		expect(
			prepare.mock.calls.filter(([sql]) =>
				sql.includes('FROM published_bundle_artifacts'),
			),
		).toHaveLength(1)
		expect(
			prepare.mock.calls.filter(([sql]) =>
				sql.includes('FROM committed_org_transfer_artifact_publications'),
			),
		).toHaveLength(1)
		expect(get.mock.calls.map(([key]) => key)).toContain(
			buildPackageAppClientPointerKvKey(identity),
		)
		await pending
	} finally {
		releaseIndex.resolve()
		prepare.mockRestore()
		get.mockRestore()
	}
})

test.each(['identity', 'template', 'prefetched template'] as const)(
	'published app %s index reads retry a transient D1 overload',
	async (read) => {
		const { env, source } = await setUp()
		const identity = { env, userId, sourceId, publishedCommit: 'commit-1' }
		await persistPublishedBundleArtifact({
			...identity,
			source: await source(),
			kind: 'app',
			entryPoint: 'app.ts',
			packageContext: null,
			...(await bundleFor('app')()),
		})
		const originalPrepare = env.APP_DB.prepare.bind(env.APP_DB)
		let indexReads = 0
		const prepare = vi
			.spyOn(env.APP_DB, 'prepare')
			.mockImplementation((sql) => {
				if (
					sql.includes('FROM published_bundle_artifacts') &&
					++indexReads === 1
				) {
					throw new Error(
						'D1_ERROR: D1 DB is overloaded. Too many requests queued.',
					)
				}
				return originalPrepare(sql)
			})
		try {
			const artifact =
				read === 'identity'
					? (
							await loadPublishedBundleArtifactByIdentity({
								...identity,
								kind: 'app',
								entryPoint: 'app.ts',
								commit: identity.publishedCommit,
							})
						)?.artifact
					: (
							await loadPublishedPackageAppWorkerTemplate({
								...identity,
								appEntry: 'app.ts',
								clientEntry: null,
								prefetchedIndex:
									read === 'prefetched template'
										? prefetchPublishedPackageAppTemplateIndex(identity)
										: undefined,
							})
						).app
			expect(artifact?.mainModule).toBe('dist/entry.js')
			expect(indexReads).toBe(2)
		} finally {
			prepare.mockRestore()
		}
	},
)

test('an index failure only rejects a template that needs verification', async () => {
	const { env, source } = await setUp()
	const identity = { env, userId, sourceId, publishedCommit: 'commit-1' }
	await persistPublishedBundleArtifact({
		...identity,
		source: await source(),
		kind: 'app',
		entryPoint: 'app.ts',
		packageContext: null,
		...(await bundleFor('app')()),
	})
	await persistPublishedBundleArtifact({
		...identity,
		source: await source(),
		kind: 'app-client',
		entryPoint: 'app-client.ts',
		packageContext: null,
		...(await bundleFor('app-client')()),
	})
	const error = new Error('Index unavailable')
	const originalPrepare = env.APP_DB.prepare.bind(env.APP_DB)
	const prepare = vi.spyOn(env.APP_DB, 'prepare').mockImplementation((sql) => {
		if (sql.includes('FROM published_bundle_artifacts')) throw error
		return originalPrepare(sql)
	})
	const load = (publishedCommit: string) =>
		loadPublishedPackageAppWorkerTemplate({
			...identity,
			publishedCommit,
			appEntry: 'app.ts',
			clientEntry: null,
		})
	try {
		await expect(load('commit-1')).rejects.toBe(error)
		await expect(load('no-template')).resolves.toEqual({
			app: null,
			client: null,
		})
		await expect(
			loadPublishedPackageAppWorkerTemplate({
				...identity,
				appEntry: 'app.ts',
				clientEntry: 'app-client.ts',
				rawApp: Promise.resolve(null),
			}),
		).resolves.toEqual({ app: null, client: undefined })
	} finally {
		prepare.mockRestore()
	}
})
