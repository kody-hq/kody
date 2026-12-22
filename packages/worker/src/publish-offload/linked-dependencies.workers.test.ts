import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { runBundledModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import { lockSecretToPackage, saveSecret } from '#worker/secrets/service.ts'
import { ensureEntitlementTestSchema } from '#worker/entitlements/test-schema.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { ensurePersonalOrg } from '#worker/orgs/provision.ts'
import { mergePublishedArtifactDependencies } from '#worker/package-runtime/module-graph-import-rewriting.ts'
import { resolveKodyDependenciesForEntryPoint } from '#worker/package-runtime/module-graph-workspace.ts'
import {
	buildKodyAppBundle,
	buildKodyImportableModuleBundle,
	buildKodyModuleBundle,
} from '#worker/package-runtime/module-graph.ts'
import { buildPublishedPackageArtifactTargetBundle } from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import { persistPublishedBundleArtifact } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { persistPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { communityForksTableSql } from '#worker/community/community-forks-test-schema.ts'
import { entitySourcesTableSql } from '#worker/repo/entity-sources-test-schema.ts'
import { ensureSecretBucketsTestSchema } from '#worker/secrets-test-schema.ts'
import { ensureSoftDeleteTestColumns } from '#worker/soft-delete/test-schema.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'
import { storageRunnerRpc } from '#worker/storage-runner.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { UserCodeError } from '#worker/user-code-error.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { buildPublishTargets } from './builder-entry.ts'
import {
	collectLinkedPackageImports,
	linkUploadedPackageImports,
	type LinkedDependencyArtifactCache,
} from './link-dependencies.ts'
import {
	hashWorkerLoaderModules,
	sha256Hex,
	workerLoaderModuleBytes,
} from './module-hashes.ts'
import { createUploadedTargetBuilders } from './persist-uploaded.ts'
import type { PublishBuildTargetEntry } from './types.ts'
import {
	PublishBuildVerificationError,
	verifyUploadedTargetModules,
} from './verify.ts'

/**
 * 6C end to end: an importer built outside Kody cloud (the builder the CLI
 * and execution contexts run, with no registry access) imports a package its
 * publisher did not write. Kody links the dependency's published artifact at
 * commit time, and at runtime the dependency's storage and secrets stay bound
 * to the dependency, not the importer.
 */

const baseUrl = 'https://kody.dev'
const encoder = new TextEncoder()

async function runSql(sql: string, ...values: Array<unknown>) {
	await env.APP_DB.prepare(sql)
		.bind(...values)
		.run()
}

async function ensureSchema() {
	await ensureEntitlementTestSchema(env.APP_DB)
	await ensureOrgsTestSchema(env.APP_DB)
	await runSql(entitySourcesTableSql)
	await runSql(`CREATE TABLE IF NOT EXISTS saved_packages (
		id TEXT PRIMARY KEY NOT NULL,
		user_id TEXT NOT NULL,
		name TEXT NOT NULL,
		kody_id TEXT NOT NULL,
		description TEXT NOT NULL,
		tags_json TEXT NOT NULL DEFAULT '[]',
		search_text TEXT,
		source_id TEXT NOT NULL,
		has_app INTEGER NOT NULL DEFAULT 0 CHECK (has_app IN (0, 1)),
		has_skills INTEGER NOT NULL DEFAULT 0 CHECK (has_skills IN (0, 1)),
		hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
		is_private INTEGER NOT NULL DEFAULT 1 CHECK (is_private IN (0, 1)),
		is_internet_visible INTEGER NOT NULL DEFAULT 0,
		locked_at TEXT,
		codemods_opted_out_at TEXT,
		redirect_page_to_app INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
		updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
	)`)
	for (const column of [
		'is_private INTEGER NOT NULL DEFAULT 1',
		'is_internet_visible INTEGER NOT NULL DEFAULT 0',
		'locked_at TEXT',
		'codemods_opted_out_at TEXT',
		'redirect_page_to_app INTEGER NOT NULL DEFAULT 0',
	]) {
		try {
			await runSql(`ALTER TABLE saved_packages ADD COLUMN ${column}`)
		} catch {
			// Column already present on newer schemas.
		}
	}
	await runSql(`CREATE TABLE IF NOT EXISTS published_bundle_artifacts (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL,
		source_id TEXT NOT NULL,
		published_commit TEXT NOT NULL,
		artifact_kind TEXT NOT NULL,
		artifact_name TEXT,
		entry_point TEXT NOT NULL,
		kv_key TEXT NOT NULL,
		dependencies_json TEXT NOT NULL DEFAULT '[]',
		built_in TEXT,
		built_context_name TEXT,
		bundle_sha256 TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`)
	await ensureSecretBucketsTestSchema(env.APP_DB)
	await runSql(communityForksTableSql)
	await ensureSoftDeleteTestColumns(env.APP_DB)
}

async function insertPackage(input: {
	userId: string
	name: string
	kodyId: string
}) {
	const unique = crypto.randomUUID()
	const packageId = `pkg-${unique}`
	const sourceId = `source-${unique}`
	const now = new Date().toISOString()
	await runSql(
		`INSERT INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, search_text,
			source_id, has_app, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, '[]', NULL, ?, 0, ?, ?)`,
		packageId,
		input.userId,
		input.name,
		input.kodyId,
		`${input.name} package`,
		sourceId,
		now,
		now,
	)
	const source = {
		id: sourceId,
		user_id: ownerIdFromStored(input.userId),
		entity_kind: 'package' as const,
		entity_id: packageId,
		repo_id: `repo-${sourceId}`,
		published_commit: `commit-${unique}`,
		indexed_commit: null,
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: now,
		updated_at: now,
	}
	await runSql(
		`INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			indexed_commit, manifest_path, source_root, created_at, updated_at
		) VALUES (?, ?, 'package', ?, ?, ?, NULL, 'package.json', '/', ?, ?)`,
		sourceId,
		input.userId,
		packageId,
		source.repo_id,
		source.published_commit,
		now,
		now,
	)
	return { packageId, sourceId, kodyId: input.kodyId, source }
}

const notesMounts = { notesToken: { name: 'notesToken', scope: 'user' } }
const notesTokenRef = '{{secret:notesToken|scope=user}}'

/** The dependency: published on Kody cloud by its own author. */
async function publishNotesDependency(userId: string) {
	const sourceFiles = {
		'package.json': JSON.stringify({
			name: '@kentcdodds/notes',
			exports: { './note-list': './src/note-list.ts' },
			kody: { id: 'notes', description: 'Notes', secretMounts: notesMounts },
		}),
		'src/note-list.ts': `import { packageSecrets, packageStorage } from 'kody:runtime'
export default async function noteList() {
	const bucket = packageStorage()
	const result = await bucket.sql('select name from notes order by name asc')
	return {
		bucketId: bucket.id,
		names: result.rows.map((row) => row.name),
		token: await packageSecrets.get('notesToken'),
	}
}`,
	}
	const notes = await insertPackage({
		userId,
		name: '@kentcdodds/notes',
		kodyId: 'notes',
	})
	await persistPublishedSourceSnapshot({
		env,
		userId,
		source: notes.source,
		snapshot: { files: sourceFiles },
	})
	const bundle = await buildKodyImportableModuleBundle({
		env,
		baseUrl,
		userId,
		sourceFiles,
		entryPoint: 'src/note-list.ts',
		rootPackageId: notes.packageId,
	})
	await persistPublishedBundleArtifact({
		env,
		userId,
		source: notes.source,
		kind: 'importable-module',
		artifactName: './note-list',
		entryPoint: 'src/note-list.ts',
		mainModule: bundle.mainModule,
		modules: bundle.modules,
		dependencies: bundle.dependencies,
		packageContext: {
			packageId: notes.packageId,
			kodyId: 'notes',
			sourceId: notes.sourceId,
		},
	})
	const runner = storageRunnerRpc({
		env,
		userId: ownerIdFromStored(userId),
		storageId: buildPackageStorageId(notes.packageId),
	})
	for (const query of [
		'create table if not exists notes (name text primary key)',
		"insert into notes (name) values ('debugging'), ('writing')",
	]) {
		await runner.sqlQuery({ query, writable: true })
	}
	await saveSecret({
		env,
		userId: ownerIdFromStored(userId),
		scope: 'user',
		name: 'notesToken',
		value: 'notes-secret-value',
		audit: null,
	})
	await lockSecretToPackage({
		env,
		userId: ownerIdFromStored(userId),
		name: 'notesToken',
		packageId: notes.packageId,
		audit: null,
	})
	return notes
}

/** The importer: also mounts `notesToken`, to try reading it directly. */
const importerFiles = {
	'package.json': JSON.stringify({
		name: '@kentcdodds/reader',
		exports: { './run': './src/run.ts' },
		kody: {
			id: 'reader',
			description: 'Reader',
			dependencies: { '@kentcdodds/notes': '*' },
			secretMounts: notesMounts,
		},
	}),
	'src/run.ts': `import { packageSecrets, packageStorage } from 'kody:runtime'
import noteList from 'kody:@kentcdodds/notes/note-list'
export default async function run() {
	let ownToken
	try {
		ownToken = await packageSecrets.get('notesToken')
	} catch (error) {
		ownToken = { error: error instanceof Error ? error.message : String(error) }
	}
	return { ownBucketId: packageStorage().id, ownToken, notes: await noteList() }
}`,
}

/** What the CLI (git tree) or the context daemon (clone) hands the builder. */
function builderFiles(files: Record<string, string>) {
	return Object.entries(files).map(([path, content]) => ({
		path,
		base64: btoa(String.fromCharCode(...encoder.encode(content))),
	}))
}

async function uploadedEntry(input: {
	target: Pick<
		PublishBuildTargetEntry,
		'kind' | 'bundleKind' | 'entryPoint'
	> & {
		artifactName?: string | null
	}
	mainModule: string
	modules: WorkerLoaderModules
}): Promise<PublishBuildTargetEntry> {
	const modules: PublishBuildTargetEntry['modules'] = {}
	for (const [path, module] of Object.entries(input.modules)) {
		const bytes = workerLoaderModuleBytes(module)
		modules[path] = {
			sha256: await sha256Hex(bytes),
			size: bytes.byteLength,
			chunks: [],
		}
	}
	return {
		kind: input.target.kind,
		bundleKind: input.target.bundleKind,
		artifactName: input.target.artifactName ?? null,
		entryPoint: input.target.entryPoint,
		mainModule: input.mainModule,
		modules,
	}
}

/** The verify + link half of `persistUploadedPublishBuildTargets` for one target. */
async function commitUploadedTarget(input: {
	userId: string
	ownPackageId: string
	uploaded: PublishBuildTargetEntry
	modules: WorkerLoaderModules
}) {
	const linkedImports = await collectLinkedPackageImports({
		sourceFiles: importerFiles,
		entryPoint: input.uploaded.entryPoint,
	})
	const { referencedLinkedImports } = await verifyUploadedTargetModules({
		uploaded: input.uploaded,
		modules: input.modules,
		ownPackageId: input.ownPackageId,
		linkedImports,
	})
	const linked = await linkUploadedPackageImports({
		env,
		baseUrl,
		userId: input.userId,
		modules: input.modules,
		linkedImports,
		referenced: referencedLinkedImports,
	})
	const dependencies = await resolveKodyDependenciesForEntryPoint({
		env,
		baseUrl,
		userId: input.userId,
		sourceFiles: importerFiles,
		entryPoint: input.uploaded.entryPoint,
	})
	return {
		mainModule: input.uploaded.mainModule,
		modules: linked.modules,
		dependencies: mergePublishedArtifactDependencies({
			dependencies,
			publishedArtifactDependencies: linked.publishedArtifactDependencies,
		}),
	}
}

async function setup() {
	silenceIncidentalRuntimeWarnings()
	await ensureSchema()
	const userId = `user-${crypto.randomUUID()}`
	await ensurePersonalOrg(env.APP_DB, {
		stableUserId: userId,
		username: `lk-${userId.slice(-12)}`,
	})
	const notes = await publishNotesDependency(userId)
	const reader = await insertPackage({
		userId,
		name: '@kentcdodds/reader',
		kodyId: 'reader',
	})
	await persistPublishedSourceSnapshot({
		env,
		userId,
		source: reader.source,
		snapshot: { files: importerFiles },
	})
	return { userId, notes, reader }
}

async function buildOffWorker(userId: string, readerPackageId: string) {
	const built = await buildPublishTargets({
		files: builderFiles(importerFiles),
		rootPackageId: readerPackageId,
		userId,
		baseUrl,
	})
	const target = built.targets.find(
		(entry) => entry.target.bundleKind === 'importable-module',
	)
	if (!target) {
		throw new Error(
			`no importable target in ${JSON.stringify(built.targets.map((entry) => entry.target))}`,
		)
	}
	return target
}

test('offloaded workflow bundles pass upload verification', async () => {
	silenceIncidentalRuntimeWarnings()
	const ownPackageId = 'pkg-offloaded-workflows'
	const built = await buildPublishTargets({
		files: builderFiles({
			'package.json': JSON.stringify({
				name: '@example/workflow-test',
				exports: { './tick': './tick.ts' },
				kody: { id: 'workflow-test', description: 'Workflow test' },
			}),
			'tick.ts': `import { workflows } from 'kody:runtime'
export default () => workflows.create({ exportName: './tick' })`,
		}),
		rootPackageId: ownPackageId,
		userId: 'owner-offloaded-workflows',
		baseUrl,
	})
	const target = built.targets.find(
		(entry) => entry.target.bundleKind === 'importable-module',
	)!
	expect(target).toBeDefined()
	await expect(
		verifyUploadedTargetModules({
			uploaded: await uploadedEntry(target),
			modules: target.modules,
			ownPackageId,
			linkedImports: new Map(),
		}),
	).resolves.toMatchObject({ referencedLinkedImports: new Set() })
})

test('linking an uploaded import of a missing dependency export fails as user code', async () => {
	await ensureSchema()
	const userId = `user-${crypto.randomUUID()}`
	await ensurePersonalOrg(env.APP_DB, {
		stableUserId: userId,
		username: `lk-${userId.slice(-12)}`,
	})
	const name = '@example/library'
	const library = await insertPackage({ userId, name, kodyId: 'library' })
	await persistPublishedSourceSnapshot({
		env,
		userId,
		source: library.source,
		snapshot: {
			files: {
				'package.json': JSON.stringify({
					name,
					exports: { '.': './main.ts' },
					kody: { id: 'library', description: 'Example package' },
				}),
				'main.ts': 'export default 42',
			},
		},
	})
	await expect(
		linkUploadedPackageImports({
			env,
			baseUrl,
			userId,
			modules: {},
			linkedImports: new Map([['placeholder', `kody:${name}/missing`]]),
			referenced: new Set(['placeholder']),
		}),
	).rejects.toSatisfy((error: unknown) => {
		expect(error).toBeInstanceOf(UserCodeError)
		expect(error).toHaveProperty(
			'message',
			'Package "library" does not define export "./missing".',
		)
		return true
	})
})

test('the offload builder uses the selected nested manifest for self-imports without a build plan', async () => {
	silenceIncidentalRuntimeWarnings()
	const manifestPath = 'packages/demo/package.json'
	const sourceFiles = {
		'package.json': JSON.stringify({ name: 'workspace', private: true }),
		[manifestPath]: JSON.stringify({
			name: '@example/demo',
			exports: {
				'.': './packages/demo/main.ts',
				'./new': './packages/demo/new.ts',
			},
			kody: { id: 'demo', description: 'Example package' },
		}),
		'packages/demo/main.ts': 'export { default } from "kody:@example/demo/new"',
		'packages/demo/new.ts': 'export default function main() { return 42 }',
	}
	const built = await buildPublishTargets({
		files: builderFiles(sourceFiles),
		rootPackageId: 'package-1',
		userId: 'user-1',
		baseUrl,
		manifestPath,
		sourceRoot: '/packages/demo',
	})
	const target = built.targets.find(
		({ target }) =>
			target.bundleKind === 'importable-module' && target.artifactName === '.',
	)
	expect(target).toBeDefined()
	const linkedImports = await collectLinkedPackageImports({
		sourceFiles,
		manifestPath,
		entryPoint: 'packages/demo/main.ts',
	})
	expect(linkedImports.size).toBe(0)
	await expect(
		verifyUploadedTargetModules({
			uploaded: await uploadedEntry(target!),
			modules: target!.modules,
			ownPackageId: 'package-1',
			linkedImports,
		}),
	).resolves.toMatchObject({ referencedLinkedImports: new Set() })
})

for (const origin of ['local', 'context'] as const) {
	test(
		`a ${origin} build links another author's package; its storage and secrets stay bound to it`,
		{ timeout: 120_000 },
		async () => {
			const { userId, notes, reader } = await setup()
			const built = await buildOffWorker(userId, reader.packageId)
			const uploadedSources = Object.values(built.modules)
				.map((module) => JSON.stringify(module))
				.join('\n')
			// The untrusted build holds no dependency code and no dependency id.
			expect(uploadedSources).toContain('__kody_linked__')
			expect(uploadedSources).not.toContain(notes.packageId)
			expect(uploadedSources).not.toContain('select name from notes')
			// The off-worker builder is deterministic: the same tree builds to the
			// same bytes on Kody.
			const rebuilt = await buildKodyImportableModuleBundle({
				env,
				baseUrl,
				userId,
				sourceFiles: importerFiles,
				entryPoint: built.target.entryPoint,
				rootPackageId: reader.packageId,
				linkKodyPackageImports: true,
			})
			expect(await hashWorkerLoaderModules(rebuilt.modules)).toEqual(
				built.moduleHashes,
			)

			const committed = await commitUploadedTarget({
				userId,
				ownPackageId: reader.packageId,
				uploaded: await uploadedEntry(built),
				modules: built.modules,
			})
			expect(committed.dependencies).toMatchObject([
				{ packageId: notes.packageId },
			])
			const run = await runBundledModuleWithRegistry(
				env,
				createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl,
					user: {
						userId: personIdFromStored(userId),
						email: 'worker@example.com',
						displayName: 'Worker Test',
					},
				}),
				committed,
				undefined,
				{
					skipCapabilityRegistry: true,
					packageContext: {
						packageId: reader.packageId,
						kodyId: reader.kodyId,
						sourceId: reader.sourceId,
					},
				},
			)
			expect(run.error).toBeUndefined()
			expect(run.result).toEqual({
				ownBucketId: buildPackageStorageId(reader.packageId),
				ownToken: {
					error: expect.stringMatching(/not allowed for package/i),
				},
				notes: {
					bucketId: buildPackageStorageId(notes.packageId),
					names: ['debugging', 'writing'],
					token: notesTokenRef,
				},
			})
			expect(JSON.stringify(run.result)).not.toContain('notes-secret-value')
		},
	)
}

test(
	'targets that import the same Kody package link it once per publish',
	{ timeout: 120_000 },
	async () => {
		const { userId, notes, reader } = await setup()
		const built = await buildOffWorker(userId, reader.packageId)
		const linkedImports = await collectLinkedPackageImports({
			sourceFiles: importerFiles,
			entryPoint: built.target.entryPoint,
		})
		const { referencedLinkedImports } = await verifyUploadedTargetModules({
			uploaded: await uploadedEntry(built),
			modules: built.modules,
			ownPackageId: reader.packageId,
			linkedImports,
		})
		const artifactCache: LinkedDependencyArtifactCache = new Map()
		const measured: Array<{ path: string; bytes: number }> = []
		const link = (cache?: LinkedDependencyArtifactCache) =>
			linkUploadedPackageImports({
				env,
				baseUrl,
				userId,
				modules: built.modules,
				linkedImports,
				referenced: referencedLinkedImports,
				...(cache ? { artifactCache: cache } : {}),
				onArtifact: async (artifact) => {
					measured.push(artifact)
				},
			})
		const first = await link(artifactCache)
		const linkedSources = Object.values(first.modules)
			.map((module) => JSON.stringify(module))
			.join('\n')
		expect(artifactCache.size).toBe(1)
		expect(linkedSources).toContain('select name from notes')
		expect(linkedSources).toContain(notes.packageId)

		const second = await link(artifactCache)
		expect(artifactCache.size).toBe(1)
		expect(second).toEqual(first)
		expect(measured).toEqual([
			{ path: 'kody:@kentcdodds/notes/note-list', bytes: expect.any(Number) },
		])
		expect(measured[0]!.bytes).toBeGreaterThan(0)
		expect(await link()).toEqual(first)
	},
)

test(
	'an upload that inlines the dependency or binds its id is refused',
	{ timeout: 120_000 },
	async () => {
		const { userId, notes, reader } = await setup()
		const built = await buildOffWorker(userId, reader.packageId)

		// A build with registry access inlines the dependency (the cloud shape).
		const inlined = await buildKodyImportableModuleBundle({
			env,
			baseUrl,
			userId,
			sourceFiles: importerFiles,
			entryPoint: built.target.entryPoint,
			rootPackageId: reader.packageId,
		})
		const inlinedRefusal = commitUploadedTarget({
			userId,
			ownPackageId: reader.packageId,
			uploaded: await uploadedEntry({ ...built, ...inlined }),
			modules: inlined.modules,
		})
		await expect(inlinedRefusal).rejects.toBeInstanceOf(
			PublishBuildVerificationError,
		)

		// The linked upload, edited to claim the dependency's bindings.
		const forged: WorkerLoaderModules = Object.fromEntries(
			Object.entries(built.modules).map(([path, module]) => [
				path,
				typeof module === 'string'
					? module.replaceAll(
							JSON.stringify(reader.packageId),
							JSON.stringify(notes.packageId),
						)
					: module,
			]),
		)
		expect(forged).not.toEqual(built.modules)
		await expect(
			commitUploadedTarget({
				userId,
				ownPackageId: reader.packageId,
				uploaded: await uploadedEntry({ ...built, modules: forged }),
				modules: forged,
			}),
		).rejects.toThrow(/not this package/)
	},
)

test(
	'an uploaded package with a separate app entry keeps its root exports importable by name',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		await ensureSchema()
		const userId = `user-${crypto.randomUUID()}`
		await ensurePersonalOrg(env.APP_DB, {
			stableUserId: userId,
			username: `os-${userId.slice(-12)}`,
		})
		const files = {
			'package.json': JSON.stringify({
				name: '@kentcdodds/os',
				exports: { '.': './src/index.ts' },
				kody: {
					id: 'os',
					description: 'OS',
					app: { entry: './src/app.ts' },
				},
			}),
			'src/index.ts': `export async function install_from_catalog(name: string) {
	return { installed: name }
}
export function list_catalog() {
	return ['notes']
}`,
			'src/app.ts': `export function getTheme() {
	return 'dark'
}
export default {
	async fetch() {
		return new Response(getTheme())
	},
}`,
		}
		const os = await insertPackage({
			userId,
			name: '@kentcdodds/os',
			kodyId: 'os',
		})
		await persistPublishedSourceSnapshot({
			env,
			userId,
			source: os.source,
			snapshot: { files },
		})
		const built = await buildPublishTargets({
			files: builderFiles(files),
			rootPackageId: os.packageId,
			userId,
			baseUrl,
		})
		const byKind = (bundleKind: string) => {
			const entry = built.targets.find(
				(candidate) => candidate.target.bundleKind === bundleKind,
			)
			if (!entry) throw new Error(`no ${bundleKind} target`)
			return entry
		}
		const app = byKind('app')
		const callable = byKind('module')
		const importable = byKind('importable-module')
		expect(app.target.entryPoint).toBe('src/app.ts')
		// The collision that matters: both export targets build from one file.
		expect(callable.target.entryPoint).toBe('src/index.ts')
		expect(importable.target.entryPoint).toBe('src/index.ts')

		const prepared = new Map(
			built.targets.map((entry) => [
				entry.target,
				{
					mainModule: entry.mainModule,
					modules: entry.modules,
					dependencies: [],
				},
			]),
		)
		const builders = createUploadedTargetBuilders(prepared)
		for (const entry of built.targets) {
			const bundle = await buildPublishedPackageArtifactTargetBundle({
				...builders,
				target: entry.target,
			})
			expect(bundle, entry.target.bundleKind).toBe(prepared.get(entry.target))
		}
		const appBundle = await buildPublishedPackageArtifactTargetBundle({
			...builders,
			target: app.target,
		})
		expect(JSON.stringify(appBundle.modules)).toContain('getTheme')

		const importableBundle = await buildPublishedPackageArtifactTargetBundle({
			...builders,
			target: importable.target,
		})
		await persistPublishedBundleArtifact({
			env,
			userId,
			source: os.source,
			kind: 'importable-module',
			artifactName: '.',
			entryPoint: importable.target.entryPoint,
			mainModule: importableBundle.mainModule,
			modules: importableBundle.modules,
			dependencies: importableBundle.dependencies,
			packageContext: {
				packageId: os.packageId,
				kodyId: 'os',
				sourceId: os.sourceId,
			},
		})
		const consumer = await buildKodyModuleBundle({
			env,
			baseUrl,
			userId,
			bundleContext: 'ad-hoc-execute',
			sourceFiles: {
				'entry.ts': `import { install_from_catalog } from 'kody:@kentcdodds/os'
import * as os from 'kody:@kentcdodds/os'
export default async function run() {
	return {
		installed: await install_from_catalog('notes'),
		catalog: os.list_catalog(),
		names: Object.keys(os).filter((name) => name !== 'default').sort(),
	}
}`,
			},
			entryPoint: 'entry.ts',
		})
		const run = await runBundledModuleWithRegistry(
			env,
			createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl,
				user: {
					userId: personIdFromStored(userId),
					email: 'worker@example.com',
					displayName: 'Worker Test',
				},
			}),
			consumer,
			undefined,
			{ skipCapabilityRegistry: true },
		)
		expect(run.error).toBeUndefined()
		expect(run.result).toEqual({
			installed: { installed: 'notes' },
			catalog: ['notes'],
			names: ['install_from_catalog', 'list_catalog'],
		})
	},
)

test(
	'an app that imports kody:runtime builds to the same modules in Kody cloud and in the offload builder',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const userId = `user-${crypto.randomUUID()}`
		const packageId = `pkg-${crypto.randomUUID()}`
		const files = {
			'package.json': JSON.stringify({
				name: '@me/runtime-app',
				exports: { '.': './src/index.ts' },
				kody: {
					id: 'runtime-app',
					description: 'App that imports kody:runtime',
					app: { entry: './src/app.ts' },
				},
			}),
			'src/index.ts': `import { packageContext } from 'kody:runtime'
export default async function main() {
	return packageContext?.packageId ?? null
}`,
			'src/app.ts': `import { packageContext } from 'kody:runtime'
export default {
	async fetch() {
		return new Response(packageContext?.packageId ?? 'none')
	},
}`,
		}
		const { createPublishBuildPlan } = await import('./build-plan.ts')
		const { planBuild, selectBuilder, verifyBuildTargets } =
			await import('./build-contract.ts')
		const plan = await createPublishBuildPlan({
			bytes: new TextEncoder().encode(files['package.json']),
			manifestPath: 'package.json',
		})
		const request = await planBuild({ packageId, commit: 'c'.repeat(40) }, plan)
		const contextBuild = await buildPublishTargets({
			files: builderFiles(files),
			rootPackageId: packageId,
			userId,
			baseUrl,
			plan,
		})
		const built = await buildPublishTargets({
			files: builderFiles(files),
			rootPackageId: packageId,
			userId,
			baseUrl,
		})
		const cloudInput = {
			env,
			baseUrl,
			userId,
			sourceFiles: files,
			rootPackageId: packageId,
		}
		const cloud = {
			app: await buildKodyAppBundle({
				...cloudInput,
				entryPoint: 'src/app.ts',
				cacheKey: null,
			}),
			module: await buildKodyModuleBundle({
				...cloudInput,
				entryPoint: 'src/index.ts',
			}),
			'importable-module': await buildKodyImportableModuleBundle({
				...cloudInput,
				entryPoint: 'src/index.ts',
			}),
		}
		await verifyBuildTargets(
			selectBuilder(request, { kind: 'cloud' }),
			plan.artifactTargets,
		)
		for (const [kind, output] of [
			['provider', built],
			['context', contextBuild],
		] as const) {
			await verifyBuildTargets(
				selectBuilder(request, { kind, buildId: kind }),
				output.targets.map((t) => t.target),
			)
		}
		for (const [bundleKind, cloudBundle] of Object.entries(cloud)) {
			const context = contextBuild.targets.find(
				(t) => t.target.bundleKind === bundleKind,
			)
			expect(context?.mainModule).toBe(cloudBundle.mainModule)
			expect(context?.modules).toEqual(cloudBundle.modules)
			const offload = built.targets.find(
				(candidate) => candidate.target.bundleKind === bundleKind,
			)
			if (!offload) throw new Error(`no ${bundleKind} target`)
			expect(offload.mainModule, bundleKind).toBe(cloudBundle.mainModule)
			expect(offload.modules, bundleKind).toEqual(cloudBundle.modules)
			const sources = Object.values(offload.modules).map((module) =>
				typeof module === 'string' ? module : (module.js ?? ''),
			)
			expect(sources.join('\n'), bundleKind).not.toMatch(/["']kody:/)
			expect(sources.join('\n'), bundleKind).toContain(
				'.__kody_virtual__/runtime.js',
			)
		}
	},
)
