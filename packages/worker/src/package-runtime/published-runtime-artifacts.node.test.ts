import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { promiseLruCacheInFlightWaitMs } from '#worker/package-registry/published-package-cache.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { readPublishedPayloadStream } from './published-payload-kv.ts'
import {
	buildPackageAppWorkerTemplateKvKey,
	deletePublishedSourceSnapshot,
	readPublishedSourceSnapshot,
	type BundleArtifactKind,
	type PublishedBundleArtifact,
	readPackageAppWorkerTemplate,
	readPublishedBundleArtifact,
	readPublishedCredentialNeeds,
	readPublishedSourceManifestSnapshot,
	readRawPackageAppWorkerTemplate,
	writePublishedBundleArtifact,
	writePublishedCredentialNeeds,
	writePublishedSourceSnapshot,
} from './published-runtime-artifacts.ts'

test('package-app credential needs reuse the commit lookup and see same-commit rewrites', async () => {
	const { kv } = createMemoryKvNamespace()
	const get = vi.fn(kv.get)
	const input = {
		env: { BUNDLE_ARTIFACTS_KV: { ...kv, get } } as unknown as Env,
		sourceId: 'source-app',
		publishedCommit: 'commit-1',
		packageAppCache: true,
	}
	const original = [{ key: 'first' }]
	const updated = [{ key: 'second' }]
	await writePublishedCredentialNeeds({ ...input, needs: original })
	await expect(readPublishedCredentialNeeds(input)).resolves.toEqual(original)
	await expect(readPublishedCredentialNeeds(input)).resolves.toEqual(original)
	expect(get).toHaveBeenCalledTimes(1)
	expect(get).toHaveBeenCalledWith(expect.stringContaining('commit-1'), {
		type: 'json',
		cacheTtl: 120,
	})
	await expect(
		readPublishedCredentialNeeds({ ...input, publishedCommit: 'commit-2' }),
	).resolves.toBeNull()
	await expect(
		readPublishedCredentialNeeds({ ...input, publishedCommit: 'commit-2' }),
	).resolves.toBeNull()
	expect(get).toHaveBeenCalledTimes(3)
	await writePublishedCredentialNeeds({ ...input, needs: updated })
	await expect(readPublishedCredentialNeeds(input)).resolves.toEqual(updated)
})

test('publishes and deletes a source snapshot larger than one KV value', async () => {
	const { kv, store } = createMemoryKvNamespace()
	const metadata = new Map<string, unknown>()
	const chunkReads: Array<string> = []
	let failSecondChunk = false
	let failFirstRollback = true
	const env = {
		BUNDLE_ARTIFACTS_KV: {
			...kv,
			async delete(key: string) {
				if (failSecondChunk && failFirstRollback && key.endsWith(':0')) {
					failFirstRollback = false
					throw new Error('KV delete rate limited')
				}
				await kv.delete(key)
			},
			async get(key: string, type: 'json' | 'stream') {
				if (type === 'json') return await kv.get(key, 'json')
				chunkReads.push(type)
				expect(key).toContain(':chunk:')
				const raw = store.get(key)
				return raw instanceof Uint8Array ? new Blob([raw]).stream() : null
			},
			async put(
				key: string,
				value: string | ArrayBuffer | ReadableStream,
				options?: KVNamespacePutOptions,
			) {
				if (failSecondChunk && key.includes(':chunk:') && key.endsWith(':1')) {
					throw new Error('KV temporarily unavailable')
				}
				const stored =
					value instanceof ReadableStream
						? await new Response(value).arrayBuffer()
						: value
				const bytes =
					typeof stored === 'string'
						? new TextEncoder().encode(stored).byteLength
						: stored.byteLength
				if (bytes > 25 * 1024 * 1024) throw new Error('KV PUT failed: 413')
				await kv.put(key, stored)
				metadata.set(key, options?.metadata ?? null)
			},
			async getWithMetadata(key: string, type: string) {
				expect(type).toBe('stream')
				const raw = await kv.get(key, 'arrayBuffer')
				return {
					value: raw ? new Response(raw).body : null,
					metadata: metadata.get(key),
				}
			},
		},
	} as unknown as Env
	const files = {
		'package.json': '{"name":"demo"}',
		'static/asset.bin': '\0'.repeat(4 * 1024 * 1024),
		'notes/readme.txt': 'é'.repeat(1024 * 1024),
	}
	const source = {
		id: 'source-1',
		published_commit: 'commit-1',
		manifest_path: 'package.json',
		source_root: '/',
		repo_id: 'repo-1',
		entity_kind: 'package',
		entity_id: 'pkg-1',
	} as unknown as EntitySourceRow
	const identity = {
		env,
		sourceId: source.id,
		publishedCommit: source.published_commit,
	}
	const key = await writePublishedSourceSnapshot({ env, source, files })
	expect(key).not.toBeNull()
	expect(store.size).toBe(4)
	const stored = await readPublishedSourceSnapshot(identity)
	expect(stored?.files).toEqual(files)
	chunkReads.length = 0
	const stream = await readPublishedPayloadStream(env.BUNDLE_ARTIFACTS_KV, key!)
	expect(chunkReads).toEqual([])
	expect(await new Response(stream).json()).toMatchObject({ files })
	expect(chunkReads).toEqual(['stream', 'stream'])
	const publishedKeys = [...store.keys()]
	failSecondChunk = true
	await expect(
		writePublishedSourceSnapshot({ env, source, files }),
	).rejects.toThrow('KV temporarily unavailable')
	expect([...store.keys()]).toEqual(publishedKeys)
	await deletePublishedSourceSnapshot(identity)
	expect(store.size).toBe(0)
})

// A bundle persisted before package `fetch` became lexical: no
// `packageBindingRewrite` marker and a free `fetch`.
function storedPreBindingArtifact(input: {
	kind: BundleArtifactKind
	mainModule: string
	source: string
}) {
	return {
		version: 1,
		kind: input.kind,
		artifactName: null,
		sourceId: 'source-own',
		publishedCommit: 'commit-1',
		entryPoint: 'src/entry.ts',
		mainModule: input.mainModule,
		dynamicDependencies: [],
		dependencies: [],
		packageContext: {
			packageId: 'pkg-own',
			kodyId: 'own',
			sourceId: 'source-own',
		},
		modules: { [input.mainModule]: input.source },
		createdAt: '2026-10-01T00:00:00.000Z',
	}
}

function envWithStoredArtifact(stored: unknown) {
	const kv = {
		async get(key: string, type?: string) {
			expect(key).toBe('bundle-artifact:key')
			expect(type).toBe('json')
			return structuredClone(stored)
		},
	}
	return { BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
}

test('readPublishedBundleArtifact keeps clean v1 payloads and rejects remix-injected ones', async () => {
	const clean = storedPreBindingArtifact({
		kind: 'app-client',
		mainModule: 'client.js',
		source: 'export default {}',
	})
	const loaded = await readPublishedBundleArtifact({
		env: envWithStoredArtifact(clean),
		kvKey: 'bundle-artifact:key',
	})
	expect(loaded).toMatchObject({
		version: 1,
		kind: 'app-client',
		mainModule: 'client.js',
		sourceId: 'source-own',
		publishedCommit: 'commit-1',
		packageContext: {
			packageId: 'pkg-own',
			kodyId: 'own',
			sourceId: 'source-own',
		},
	})
	expect(loaded?.modules).toEqual({ 'client.js': 'export default {}' })
	expect(loaded).not.toHaveProperty('remixVersion')
	expect(loaded).not.toHaveProperty('remixUiVersion')

	for (const stored of [
		{ ...clean, version: 2 },
		{ ...clean, remixVersion: '3.0.0' },
		{ ...clean, remixUiVersion: '0.12.1' },
		{ ...clean, modules: null },
	]) {
		await expect(
			readPublishedBundleArtifact({
				env: envWithStoredArtifact(stored),
				kvKey: 'bundle-artifact:key',
			}),
		).resolves.toBeNull()
	}
})

test('readPublishedBundleArtifact returns an app-client bundle with a free fetch byte-identical', async () => {
	const clientSource = [
		'async function load() {',
		'  const response = await fetch("/api/items");',
		'  return await response.json();',
		'}',
		'load().then((items) => console.log(items));',
	].join('\n')
	const artifact = await readPublishedBundleArtifact({
		env: envWithStoredArtifact(
			storedPreBindingArtifact({
				kind: 'app-client',
				mainModule: 'client.abcdefghijklmnop.js',
				source: clientSource,
			}),
		),
		kvKey: 'bundle-artifact:key',
	})
	const served = artifact?.modules['client.abcdefghijklmnop.js']
	expect(served).toBe(clientSource)
})

test('readPublishedBundleArtifact still binds a pre-fix server bundle fetch to its package', async () => {
	const serverSource =
		'export default async function run() {\n  return await fetch("https://example.com");\n}'
	for (const kind of ['app', 'job', 'module', 'importable-module'] as const) {
		const artifact = await readPublishedBundleArtifact({
			env: envWithStoredArtifact(
				storedPreBindingArtifact({
					kind,
					mainModule: 'bundle.js',
					source: serverSource,
				}),
			),
			kvKey: 'bundle-artifact:key',
		})
		const served = artifact?.modules['bundle.js']
		expect(served).toContain(
			'import { __kodyCreatePackageBoundFetch as __kodyPreBindingBoundFetch } from "./.__kody_virtual__/runtime.js";',
		)
		expect(served).toContain(
			'const fetch = __kodyPreBindingBoundFetch("pkg-own");',
		)
		expect(served).toContain(serverSource)
	}
})

function fakeKvEnv() {
	const store = new Map<string, string>()
	const kv = {
		async put(key: string, value: string) {
			store.set(key, value)
		},
		async get(key: string, options?: string | KVNamespaceGetOptions<'json'>) {
			const value = store.get(key)
			if (value === undefined) return null
			const type = typeof options === 'string' ? options : options?.type
			return type === 'json' ? JSON.parse(value) : value
		},
		async delete(key: string) {
			store.delete(key)
		},
		async list(options?: { prefix?: string }) {
			const prefix = options?.prefix ?? ''
			return {
				keys: [...store.keys()]
					.filter((name) => name.startsWith(prefix))
					.map((name) => ({ name })),
				list_complete: true,
			}
		},
	}
	return { store, env: { BUNDLE_ARTIFACTS_KV: kv } as unknown as Env }
}

function publishedArtifact(
	kind: BundleArtifactKind,
	overrides: Partial<PublishedBundleArtifact> = {},
): PublishedBundleArtifact {
	return {
		version: 1,
		kind,
		artifactName: null,
		sourceId: 'source-app',
		publishedCommit: 'commit-2',
		entryPoint: kind === 'app' ? 'src/app.ts' : 'src/client.ts',
		mainModule: kind === 'app' ? 'app.js' : 'client-abc123.js',
		modules: { [kind === 'app' ? 'app.js' : 'client-abc123.js']: 'export {}' },
		dependencies: [],
		dynamicDependencies: [],
		packageContext: {
			packageId: 'pkg-app',
			kodyId: 'hello',
			sourceId: 'source-app',
		},
		createdAt: '2026-10-31T00:00:00.000Z',
		packageBindingRewrite: 1,
		...overrides,
	}
}

test('publish writes the package-app worker template next to the app and client bundles', async () => {
	const { env } = fakeKvEnv()
	await writePublishedBundleArtifact({
		env,
		artifact: publishedArtifact('app'),
	})
	await writePublishedBundleArtifact({
		env,
		artifact: publishedArtifact('app-client'),
	})
	const parts = await readPackageAppWorkerTemplate({
		env,
		sourceId: 'source-app',
		publishedCommit: 'commit-2',
		appEntry: './src/app.ts',
		clientEntry: 'src/client.ts',
	})
	expect(parts.app?.mainModule).toBe('app.js')
	expect(parts.app?.modules).toEqual({ 'app.js': 'export {}' })
	expect(parts.client).toEqual({ mainModule: 'client-abc123.js' })
})

test('a package published before templates reads no template, so serve falls back', async () => {
	const { env } = fakeKvEnv()
	await expect(
		readPackageAppWorkerTemplate({
			env,
			sourceId: 'source-app',
			publishedCommit: 'commit-2',
			appEntry: 'src/app.ts',
			clientEntry: 'src/client.ts',
		}),
	).resolves.toEqual({ app: null, client: undefined })
})

test('a template for another commit or entry is ignored; no client entry means no client', async () => {
	const { env } = fakeKvEnv()
	await writePublishedBundleArtifact({
		env,
		artifact: publishedArtifact('app'),
	})
	await expect(
		readPackageAppWorkerTemplate({
			env,
			sourceId: 'source-app',
			publishedCommit: 'commit-2',
			appEntry: 'src/other.ts',
			clientEntry: null,
		}),
	).resolves.toEqual({ app: null, client: null })
	await expect(
		readPackageAppWorkerTemplate({
			env,
			sourceId: 'source-app',
			publishedCommit: 'commit-3',
			appEntry: 'src/app.ts',
			clientEntry: null,
		}),
	).resolves.toMatchObject({ app: null })
})

test('a prefetched server template is checked against the resolved identity and entry', async () => {
	const { env } = fakeKvEnv()
	const artifact = publishedArtifact('app')
	await writePublishedBundleArtifact({ env, artifact })
	const { sourceId, publishedCommit, entryPoint } = artifact
	const rawApp = readRawPackageAppWorkerTemplate({
		env,
		sourceId,
		publishedCommit,
	})
	const read = (
		overrides: {
			sourceId?: string
			publishedCommit?: string
			appEntry?: string
		} = {},
	) =>
		readPackageAppWorkerTemplate({
			env,
			sourceId,
			publishedCommit,
			appEntry: entryPoint,
			clientEntry: null,
			rawApp,
			...overrides,
		})
	await expect(read()).resolves.toMatchObject({ app: { mainModule: 'app.js' } })
	await expect(read({ appEntry: 'src/other.ts' })).resolves.toEqual({
		app: null,
		client: null,
	})
	await expect(read({ publishedCommit: 'other-commit' })).resolves.toEqual({
		app: null,
		client: null,
	})
	await expect(read({ sourceId: 'other-source' })).resolves.toEqual({
		app: null,
		client: null,
	})
})

test('module and job bundles never write a package-app template', async () => {
	const { env, store } = fakeKvEnv()
	await writePublishedBundleArtifact({
		env,
		artifact: publishedArtifact('module', { artifactName: 'run' }),
	})
	expect([...store.keys()].some((key) => key.startsWith('package-app'))).toBe(
		false,
	)
})

test('a same-commit snapshot repair drops the template so cold builds fall back', async () => {
	const { env } = fakeKvEnv()
	await writePublishedBundleArtifact({
		env,
		artifact: publishedArtifact('app'),
	})
	await writePublishedBundleArtifact({
		env,
		artifact: publishedArtifact('app-client'),
	})
	await writePublishedSourceSnapshot({
		env,
		source: {
			id: 'source-app',
			published_commit: 'commit-2',
			manifest_path: 'package.json',
			source_root: '/',
			repo_id: 'repo-1',
			entity_kind: 'package',
			entity_id: 'pkg-app',
		} as unknown as EntitySourceRow,
		files: { 'package.json': '{}' },
		invalidateExistingArtifacts: true,
	})
	await expect(
		readPackageAppWorkerTemplate({
			env,
			sourceId: 'source-app',
			publishedCommit: 'commit-2',
			appEntry: 'src/app.ts',
			clientEntry: 'src/client.ts',
		}),
	).resolves.toEqual({ app: null, client: undefined })
})

test('manifest reads do not pin the old value across a same-commit repair', async () => {
	const { kv } = createMemoryKvNamespace()
	const get = vi.fn(kv.get)
	const env = { BUNDLE_ARTIFACTS_KV: { ...kv, get } } as unknown as Env
	const source = {
		id: 'source-app',
		published_commit: 'commit-2',
		manifest_path: 'package.json',
		source_root: '/',
		repo_id: 'repo-1',
		entity_kind: 'package',
		entity_id: 'pkg-app',
	} as unknown as EntitySourceRow
	const read = () =>
		readPublishedSourceManifestSnapshot({
			env,
			sourceId: source.id,
			publishedCommit: source.published_commit,
		})
	const repairedManifest = JSON.stringify({ exports: { '.': './index.ts' } })
	await writePublishedSourceSnapshot({
		env,
		source,
		files: { 'package.json': '{}' },
	})
	await expect(read()).resolves.toMatchObject({ manifestContent: '{}' })
	await writePublishedSourceSnapshot({
		env,
		source,
		files: {
			'package.json': repairedManifest,
			'index.ts': 'export default () => null',
		},
		invalidateExistingArtifacts: true,
	})
	await expect(read()).resolves.toMatchObject({
		manifestContent: repairedManifest,
	})
	expect(get.mock.calls).toEqual([
		[expect.stringContaining('commit-2'), 'json'],
		[expect.stringContaining('commit-2'), 'json'],
	])
})

test('a manifest read takes over an orphaned transfer publication lookup', async () => {
	const { env } = fakeKvEnv()
	const source = {
		id: 'source-app',
		published_commit: 'commit-2',
		manifest_path: 'package.json',
		source_root: '/',
	} as EntitySourceRow
	await writePublishedSourceSnapshot({
		env,
		source,
		files: { 'package.json': '{}' },
	})
	const first = vi
		.fn()
		.mockImplementationOnce(() => new Promise(() => {}))
		.mockResolvedValueOnce(null)
	const db = {
		prepare: () => ({ bind: () => ({ first }) }),
	} as unknown as D1Database
	const read = () =>
		readPublishedSourceManifestSnapshot({
			env: { ...env, APP_DB: db },
			sourceId: source.id,
			publishedCommit: source.published_commit,
		})

	vi.useFakeTimers()
	try {
		void read()
		const waiting = read()
		expect(first).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(promiseLruCacheInFlightWaitMs)
		await expect(waiting).resolves.toMatchObject({ manifestContent: '{}' })
		expect(first).toHaveBeenCalledTimes(2)
	} finally {
		vi.useRealTimers()
	}
})

const linkedDependencyPrefix = `.__kody_linked__/artifacts/${'ab'.repeat(48)}/cd12`

function linkedBuildArtifact(
	overrides: Partial<PublishedBundleArtifact> = {},
): PublishedBundleArtifact {
	return publishedArtifact('app', {
		kind: 'module',
		entryPoint: 'src/a.ts',
		mainModule: 'a.js',
		modules: {
			'a.js': 'import "./.__kody_linked__/dep.js"',
			'.__kody_linked__/dep.js': 'export * from "./artifacts/x"',
			[`${linkedDependencyPrefix}/main.js`]: 'export const dep = 1',
			[`${linkedDependencyPrefix}/lib/util.js`]: 'export const util = 2',
		},
		...overrides,
	})
}

test('transfer payloads do not overwrite canonical snapshots, bundles, or template parts', async () => {
	const { env: kvEnv, store } = fakeKvEnv()
	using sqlite = new DatabaseSync(':memory:')
	for (const file of [
		'0457-org-transfer-staging.sql',
		'0458-org-transfer-artifacts.sql',
		'0460-org-transfer-reconciliation.sql',
	]) {
		sqlite.exec(
			readFileSync(
				new URL(`../../migrations/${file}`, import.meta.url),
				'utf8',
			),
		)
	}
	const env = { ...kvEnv, APP_DB: createD1FromSqlite(sqlite) }
	const source = {
		id: 'source-app',
		published_commit: 'commit-2',
		manifest_path: 'package.json',
		source_root: '/',
		repo_id: 'repo-1',
		entity_kind: 'package',
		entity_id: 'pkg-1',
	} as unknown as EntitySourceRow
	const original = { 'package.json': '{"name":"original"}' }
	const staged = { 'package.json': '{"name":"staged"}' }
	const app = publishedArtifact('app')
	const client = publishedArtifact('app-client')
	await writePublishedSourceSnapshot({ env, source, files: original })
	const canonicalBundle = await writePublishedBundleArtifact({
		env,
		artifact: app,
	})
	await writePublishedBundleArtifact({ env, artifact: client })
	const canonical = new Map(store)
	const transferId = 'transfer-1'
	const transfer = { id: transferId, createdAt: app.createdAt }
	const stagedApp = linkedBuildArtifact({
		kind: 'app',
		entryPoint: app.entryPoint,
	})
	const stagedClient = {
		...client,
		mainModule: 'staged-client.js',
		modules: { 'staged-client.js': 'export {}' },
	}
	const write = async () => {
		await writePublishedSourceSnapshot({ env, source, files: staged, transfer })
		await writePublishedBundleArtifact({
			env,
			artifact: stagedClient,
			transferId,
		})
		return writePublishedBundleArtifact({
			env,
			artifact: stagedApp,
			transferId,
		})
	}
	const stagedBundle = await write()
	const first = new Map(store)
	expect(await write()).toBe(stagedBundle)
	expect(store).toEqual(first)
	for (const [key, value] of canonical) expect(store.get(key)).toEqual(value)
	const identity = {
		env,
		sourceId: source.id,
		publishedCommit: source.published_commit!,
	}
	const template = {
		...identity,
		appEntry: app.entryPoint,
		clientEntry: client.entryPoint,
	}
	expect((await readPublishedSourceSnapshot(identity))?.files).toEqual(original)
	expect(
		(await readPackageAppWorkerTemplate(template)).client?.mainModule,
	).toBe(client.mainModule)
	sqlite.exec(`
		INSERT INTO org_transfer_staging
			(transfer_id, source_owner_id, target_owner_id, fingerprint, storage_ids_json, expires_at_ms, state)
			VALUES ('transfer-1', 'owner-from', 'owner-to', 'fingerprint', '[]', 1000, 'staging');
		INSERT INTO org_transfer_artifact_publications VALUES ('source-app', 'commit-2', 'transfer-1');
	`)
	expect((await readPublishedSourceSnapshot(identity))?.files).toEqual(original)
	sqlite
		.prepare(
			"UPDATE org_transfer_staging SET state = 'committed', committed_at_ms = ? WHERE transfer_id = 'transfer-1'",
		)
		.run(Date.parse('2026-11-01T00:00:00.000Z'))
	expect((await readPublishedSourceSnapshot(identity))?.createdAt).toBe(
		'2026-11-01T00:00:00.000Z',
	)
	expect((await readPublishedSourceSnapshot(identity))?.files).toEqual(staged)
	expect(
		(await readPublishedSourceManifestSnapshot(identity))?.manifestContent,
	).toBe(staged['package.json'])
	expect(
		(await readPublishedBundleArtifact({ env, kvKey: canonicalBundle }))
			?.modules,
	).toEqual(app.modules)
	expect(
		(await readPublishedBundleArtifact({ env, kvKey: stagedBundle }))?.modules,
	).toEqual(stagedApp.modules)
	const parts = await readPackageAppWorkerTemplate(template)
	expect(parts.app?.modules).toEqual(stagedApp.modules)
	expect(parts.client?.mainModule).toBe(stagedClient.mainModule)
	expect([...store.keys()].filter((key) => !canonical.has(key))).toHaveLength(7)
	expect(
		[...store.keys()]
			.filter((key) => !canonical.has(key))
			.every((key) => key.startsWith('org-transfer-artifacts:transfer-1:')),
	).toBe(true)
	const repaired = { ...staged, 'package.json': '{"repaired":true}' }
	const refreshStarted = Date.now()
	await writePublishedSourceSnapshot({
		env,
		source,
		files: repaired,
		resolvePublication: true,
		invalidateExistingArtifacts: true,
	})
	const refreshed = await readPublishedSourceSnapshot(identity)
	expect(Date.parse(refreshed!.createdAt)).toBeGreaterThanOrEqual(
		refreshStarted,
	)
	expect(refreshed?.files).toEqual(repaired)
	await writePublishedSourceSnapshot({
		env,
		source,
		files: repaired,
		recoveredFromArtifacts: true,
		invalidateExistingArtifacts: true,
	})
	expect((await readPublishedSourceSnapshot(identity))?.files).toEqual(repaired)
	expect(
		(await readPublishedSourceManifestSnapshot(identity))?.manifestContent,
	).toBe(repaired['package.json'])
	expect((await readPackageAppWorkerTemplate(template)).app).toBeNull()
	for (const [key, value] of canonical) expect(store.get(key)).toEqual(value)
})

test('stages and reads a bundle whose canonical key fits but its prefixed key does not', async () => {
	const { env } = fakeKvEnv()
	const base = linkedBuildArtifact({
		entryPoint: 'x',
		publishedCommit: 'commit-long-key',
	})
	const short = await writePublishedBundleArtifact({ env, artifact: base })
	const artifact = { ...base, entryPoint: 'x'.repeat(501 - short.length) }
	const canonical = await writePublishedBundleArtifact({ env, artifact })
	expect(canonical).toHaveLength(500)
	const staged = await writePublishedBundleArtifact({
		env,
		artifact,
		transferId: 'long-bundle-test',
	})
	expect(new TextEncoder().encode(staged).byteLength).toBeLessThanOrEqual(512)
	expect(staged).toMatch(/^org-transfer-artifacts:long-bundle-test:sha256:/)
	expect(
		(await readPublishedBundleArtifact({ env, kvKey: staged }))?.entryPoint,
	).toBe(artifact.entryPoint)
})

test('targets of one commit that link the same dependency store its modules once and read them back', async () => {
	const { env, store } = fakeKvEnv()
	const first = linkedBuildArtifact({
		credentialImports: [
			{
				importer: null,
				specifier: 'kody:@former/leaf',
				pin: {
					sourceId: 'leaf',
					publishedCommit: 'built-l1',
					packageName: '@current/leaf',
				},
				embeddedImports: [],
			},
		],
	})
	const second = linkedBuildArtifact({
		entryPoint: 'src/b.ts',
		mainModule: 'b.js',
		modules: { ...first.modules, 'b.js': 'export {}' },
	})
	const firstKey = await writePublishedBundleArtifact({ env, artifact: first })
	const secondKey = await writePublishedBundleArtifact({
		env,
		artifact: second,
	})

	const linkedKeys = [...store.keys()].filter((key) =>
		key.startsWith('linked-artifact:v1:source-app:commit-2:'),
	)
	expect(linkedKeys).toHaveLength(1)
	const stored = JSON.parse(store.get(firstKey)!)
	expect(Object.keys(stored.modules).sort()).toEqual([
		'.__kody_linked__/dep.js',
		'a.js',
	])
	expect(stored.linkedArtifacts).toEqual([
		{
			prefix: linkedDependencyPrefix,
			sha256: linkedKeys[0]!.split(':').at(-1),
		},
	])

	for (const [kvKey, artifact] of [
		[firstKey, first],
		[secondKey, second],
	] as const) {
		const loaded = await readPublishedBundleArtifact({ env, kvKey })
		expect(loaded?.modules).toEqual(artifact.modules)
		expect(loaded?.credentialImports).toEqual(artifact.credentialImports)
	}
})

test('an artifact whose linked dependency modules are gone reads as missing', async () => {
	const { env, store } = fakeKvEnv()
	const kvKey = await writePublishedBundleArtifact({
		env,
		artifact: linkedBuildArtifact({ publishedCommit: 'commit-gone' }),
	})
	for (const key of store.keys()) {
		if (key.startsWith('linked-artifact:')) store.delete(key)
	}
	consoleWarn.mockImplementation(() => {})
	await expect(readPublishedBundleArtifact({ env, kvKey })).resolves.toBeNull()
	expect(consoleWarn).toHaveBeenCalledWith(
		'published-bundle-linked-artifact-missing',
		expect.objectContaining({ prefix: linkedDependencyPrefix }),
	)
})

test.each(['inline', 'linked'] as const)(
	'a published app template inlines linked groups only within its size budget (%s)',
	async (mode) => {
		const { env, store } = fakeKvEnv()
		const get = vi.spyOn(env.BUNDLE_ARTIFACTS_KV, 'get')
		const linkedModule = `${linkedDependencyPrefix}/main.js`
		const artifact = linkedBuildArtifact({
			kind: 'app',
			publishedCommit: `template-${mode}`,
			packageBindingRewrite: 2,
			...(mode === 'linked' && {
				modules: {
					...linkedBuildArtifact().modules,
					[linkedModule]: ' '.repeat(4 * 1024 * 1024),
				},
			}),
		})
		const kvKey = await writePublishedBundleArtifact({ env, artifact })
		const templateKey = buildPackageAppWorkerTemplateKvKey(artifact)
		const stored = JSON.parse(store.get(kvKey)!)
		const template = JSON.parse(store.get(templateKey)!)
		expect(stored.linkedArtifacts).toHaveLength(1)
		expect(stored.modules[linkedModule]).toBeUndefined()
		const { sha256 } = stored.linkedArtifacts[0]
		const groupKey = `linked-artifact:v1:${artifact.sourceId}:${artifact.publishedCommit}:${sha256}`
		if (mode === 'inline') {
			expect(template.linkedArtifacts).toBeUndefined()
			expect(template.modules[linkedModule]).toBe(
				artifact.modules[linkedModule],
			)
		} else {
			expect(template.linkedArtifacts).toEqual(stored.linkedArtifacts)
			expect(template.modules[linkedModule]).toBeUndefined()
		}
		get.mockClear()
		const verify = vi.fn(async () => true)
		const { app } = await readPackageAppWorkerTemplate({
			env,
			sourceId: artifact.sourceId,
			publishedCommit: artifact.publishedCommit,
			appEntry: artifact.entryPoint,
			clientEntry: null,
			verify,
		})
		expect(app?.modules).toEqual(artifact.modules)
		expect(verify).toHaveBeenCalledExactlyOnceWith(app)
		expect(get.mock.calls.map(([key]) => key)).toEqual(
			mode === 'inline' ? [templateKey] : [templateKey, groupKey],
		)
	},
)

test('an artifact stored with its linked dependency modules inline still reads', async () => {
	const { env, store } = fakeKvEnv()
	const artifact = linkedBuildArtifact()
	store.set('legacy', JSON.stringify(artifact))
	const loaded = await readPublishedBundleArtifact({ env, kvKey: 'legacy' })
	expect(loaded?.modules).toEqual(artifact.modules)
})

// A valid module of exactly `size` bytes: the header, then one custom
// section padded to fill the rest and ending in `seed`.
const wasmBytes = (seed: number, size = 16) => {
	const bytes = new Uint8Array(size)
	bytes.set([0, 97, 115, 109, 1, 0, 0, 0])
	const leb: Array<number> = []
	for (let length = size - 14; ; length >>>= 7) {
		leb.push((length & 0x7f) | (length >= 0x80 ? 0x80 : 0))
		if (length < 0x80) break
	}
	while (leb.length < 5) {
		leb[leb.length - 1]! |= 0x80
		leb.push(0)
	}
	bytes.set([0, ...leb, 1, 0x78], 8)
	bytes[size - 1] = seed
	return bytes.buffer
}

function fakeWasmEnv() {
	const { store, env } = fakeKvEnv()
	const objects = new Map<string, ArrayBuffer>()
	const bucket = {
		async head(key: string) {
			return objects.has(key) ? {} : null
		},
		async put(key: string, value: ArrayBuffer) {
			objects.set(key, value.slice(0))
		},
		async get(key: string) {
			const value = objects.get(key)
			return value ? { arrayBuffer: async () => value.slice(0) } : null
		},
	}
	return {
		store,
		objects,
		env: { ...env, PACKAGE_WASM: bucket } as unknown as Env,
	}
}

function wasmAppArtifact(wasm: ArrayBuffer) {
	return publishedArtifact('app', {
		mainModule: 'app.js',
		modules: {
			'app.js': 'import mod from "./add.wasm"; export default {}',
			'add.wasm': { wasm },
		},
	})
}

test('inline Wasm modules round-trip and the template copy stores a pointer, not bytes', async () => {
	const { env, store } = fakeWasmEnv()
	const artifact = wasmAppArtifact(wasmBytes(2))
	const kvKey = await writePublishedBundleArtifact({
		env,
		artifact,
	})
	const stored = JSON.parse(store.get(kvKey)!)
	const sha256 = stored.modules['add.wasm'].wasm.sha256
	expect(stored.wasmModules[sha256]).toMatchObject({
		byteSize: 16,
		storage: { kind: 'inline' },
	})
	const templateKey = [...store.keys()].find((key) =>
		key.startsWith('package-app-template:'),
	)!
	// Open item 1: the template is its own KV value, so it must not carry a
	// second copy of the bytes.
	expect(templateKey).not.toBe(kvKey)
	const template = JSON.parse(store.get(templateKey)!)
	expect(template.wasmModules[sha256].storage).toEqual({
		kind: 'artifact',
		kvKey,
	})
	expect(store.get(templateKey)).not.toContain(
		stored.wasmModules[sha256].storage.base64,
	)

	const loaded = await readPublishedBundleArtifact({ env, kvKey })
	expect(loaded?.modules).toEqual(artifact.modules)
	const parts = await readPackageAppWorkerTemplate({
		env,
		sourceId: artifact.sourceId,
		publishedCommit: artifact.publishedCommit,
		appEntry: artifact.entryPoint,
		clientEntry: null,
	})
	expect(parts.app?.modules).toEqual(artifact.modules)
})

test('Wasm modules over the inline limit are read from PACKAGE_WASM by content address', async () => {
	const { env, store, objects } = fakeWasmEnv()
	const artifact = wasmAppArtifact(wasmBytes(3, 4 * 1024 * 1024 + 1))
	const kvKey = await writePublishedBundleArtifact({
		env,
		artifact,
	})
	const stored = JSON.parse(store.get(kvKey)!)
	const sha256 = stored.modules['add.wasm'].wasm.sha256
	expect(stored.wasmModules[sha256].storage).toEqual({
		kind: 'r2',
		key: `sha256/${sha256.slice(0, 2)}/${sha256}.wasm`,
	})
	expect(objects.has(stored.wasmModules[sha256].storage.key)).toBe(true)
	expect(store.get(kvKey)!.length).toBeLessThan(10_000)

	const loaded = await readPublishedBundleArtifact({ env, kvKey })
	expect(loaded?.modules).toEqual(artifact.modules)

	objects.set(stored.wasmModules[sha256].storage.key, wasmBytes(9))
	await expect(readPublishedBundleArtifact({ env, kvKey })).rejects.toThrow(
		'failed its integrity check',
	)
	objects.clear()
	await expect(readPublishedBundleArtifact({ env, kvKey })).rejects.toThrow(
		'is missing',
	)
})

test('reading an R2-backed Wasm artifact without PACKAGE_WASM fails loudly', async () => {
	const { env, store } = fakeWasmEnv()
	const kvKey = await writePublishedBundleArtifact({
		env,
		artifact: wasmAppArtifact(wasmBytes(4, 4 * 1024 * 1024 + 1)),
	})
	const { env: kvOnly } = fakeKvEnv()
	const kv = (kvOnly as unknown as { BUNDLE_ARTIFACTS_KV: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	await kv.put(kvKey, store.get(kvKey)!)
	await expect(
		readPublishedBundleArtifact({ env: kvOnly, kvKey }),
	).rejects.toThrow('Missing PACKAGE_WASM binding')
})

// Open item 16: package A imports a package B export whose module graph uses
// Wasm. B's modules ride under A's linked prefix and move to a shared linked
// group; the `{ wasm: { sha256 } }` pointer must survive storage and restore.
test('a linked dependency that uses Wasm carries its typed module through linked groups', async () => {
	const { env, store } = fakeWasmEnv()
	const artifact = linkedBuildArtifact({
		modules: {
			...linkedBuildArtifact().modules,
			[`${linkedDependencyPrefix}/add.wasm`]: { wasm: wasmBytes(5) },
		},
	})
	const kvKey = await writePublishedBundleArtifact({
		env,
		artifact,
	})
	const stored = JSON.parse(store.get(kvKey)!)
	expect(stored.linkedArtifacts).toHaveLength(1)
	expect(Object.keys(stored.wasmModules)).toHaveLength(1)
	const linkedKey = [...store.keys()].find((key) =>
		key.startsWith('linked-artifact:'),
	)!
	expect(JSON.parse(store.get(linkedKey)!)).toMatchObject({
		'add.wasm': { wasm: { sha256: Object.keys(stored.wasmModules)[0] } },
	})
	const loaded = await readPublishedBundleArtifact({ env, kvKey })
	expect(loaded?.modules).toEqual(artifact.modules)
})
