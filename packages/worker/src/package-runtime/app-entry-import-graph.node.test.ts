import type * as SourceModule from '#worker/package-registry/source.ts'
import type * as PublishedSourceModule from '#worker/repo/published-source.ts'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import {
	authorize,
	AuthorizationError,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import {
	type ClosurePackage,
	scanPackageAppImportClosure,
} from '#worker/package-codemods/package-app-capability-closure.ts'
import {
	computePackageCapabilitySet,
	filterProfileGrantsForAppGraph,
} from '#worker/package-capabilities/compute-package-capability-set.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	collectAppEntryReachableFiles,
	collectStaticKodySpecifiersFromFiles,
	resolveAppEntryKodyDependenciesWithFiles,
	resolveNonAppPackageStaticKodyDependencies,
} from './app-entry-import-graph.ts'
import {
	loadPackageAppRunsAs,
	recordPackageAppPublisher,
} from './package-app-authority.ts'
import { recordPackageAppProfileGrantNeeds } from './package-app-profile.ts'
import {
	reconcilePackageAppProfile,
	scanPackageAppForProfile,
} from './package-app-profile-publish.ts'
import {
	createComputedDynamicImportGuardSource,
	createRemovedDynamicKodyImportHelperSource,
} from './runtime-source-modules.ts'
import { prepareKodyGraphFiles } from './module-graph-import-rewriting.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)

const mockPackagesBySourceId = new Map<
	string,
	{
		source: {
			id: string
			user_id: string
			entity_id: string
			manifest_path: string
			source_root: string
			published_commit: string
		}
		manifest: AuthoredPackageJson
		files: Record<string, string>
	}
>()

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof SourceModule>()
	return {
		...actual,
		loadPackageManifestBySourceId: async (input: { sourceId: string }) => {
			const hit = mockPackagesBySourceId.get(input.sourceId)
			if (!hit) throw new Error(`Mock manifest missing for ${input.sourceId}`)
			return { manifest: hit.manifest, source: hit.source }
		},
		loadServingPackageSourceBySourceId: async (input: { sourceId: string }) => {
			const hit = mockPackagesBySourceId.get(input.sourceId)
			if (!hit) throw new Error(`Mock source missing for ${input.sourceId}`)
			return hit
		},
		loadPackageSourceBySourceId: async (input: { sourceId: string }) => {
			const hit = mockPackagesBySourceId.get(input.sourceId)
			if (!hit) throw new Error(`Mock source missing for ${input.sourceId}`)
			return hit
		},
	}
})

vi.mock('#worker/repo/published-source.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof PublishedSourceModule>()
	return {
		...actual,
		loadPublishedEntityManifest: async (input: { sourceId: string }) => {
			const hit = mockPackagesBySourceId.get(input.sourceId)
			if (!hit) throw new Error(`Mock manifest missing for ${input.sourceId}`)
			return { manifest: hit.manifest, source: hit.source }
		},
	}
})

afterEach(() => {
	mockPackagesBySourceId.clear()
})

function makeManifest(
	name: string,
	kody: Record<string, unknown>,
	exports: Record<string, string> = { '.': './src/index.ts' },
): AuthoredPackageJson {
	return {
		name,
		exports,
		kody: {
			description: `${name} fixture`,
			...kody,
		},
	} as unknown as AuthoredPackageJson
}

function setupOrgDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	const orgId = ownerIdFromStored('org-acme')
	const ownerId = 'person-owner'
	const now = '2026-12-01T00:00:00.000Z'
	sqlite
		.prepare(
			`INSERT INTO users (id, email, username, stable_user_id, password_hash, email_verified_at)
			 VALUES (?, ?, ?, ?, 'hash', ?)`,
		)
		.run(1, 'owner@acme.example', 'owner', ownerId, now)
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'acme', 'pro', ?, ?)`,
		)
		.run(orgId, now, now)
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, ?, ?)`,
		)
		.run(orgId, ownerId, 'owner', now)

	const registerPackage = (input: {
		id: string
		kodyId: string
		name: string
		sourceId: string
		commit: string
		hasApp?: boolean
		manifest: AuthoredPackageJson
		files: Record<string, string>
	}) => {
		sqlite
			.prepare(
				`INSERT INTO entity_sources (
					id, user_id, entity_kind, entity_id, repo_id, manifest_path, source_root, published_commit, created_at, updated_at
				) VALUES (?, ?, 'package', ?, ?, 'package.json', '', ?, ?, ?)`,
			)
			.run(
				input.sourceId,
				orgId,
				input.id,
				`repo-${input.id}`,
				input.commit,
				now,
				now,
			)
		sqlite
			.prepare(
				`INSERT INTO saved_packages (
					id, user_id, kody_id, name, description, source_id, has_app, is_internet_visible, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
			)
			.run(
				input.id,
				orgId,
				input.kodyId,
				input.name,
				`${input.name} fixture`,
				input.sourceId,
				input.hasApp ? 1 : 0,
				now,
				now,
			)
		mockPackagesBySourceId.set(input.sourceId, {
			source: {
				id: input.sourceId,
				user_id: orgId,
				entity_id: input.id,
				manifest_path: 'package.json',
				source_root: '',
				published_commit: input.commit,
			},
			manifest: input.manifest,
			files: input.files,
		})
	}

	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: {
			get: async (key: string, type?: string) => {
				if (key.includes('credential-needs')) {
					const payload = { version: 1, needs: [] }
					return type === 'json' ? payload : JSON.stringify(payload)
				}
				return null
			},
		},
	} as unknown as Env

	return { sqlite, db, env, orgId, ownerId, registerPackage }
}

test('app entry graph excludes unreached sibling files and declared kody.dependencies', async () => {
	const t = setupOrgDb()

	const adminManifest = makeManifest(
		'@acme/admin-tools',
		{
			capabilities: ['secretList'],
			credentials: {
				github: {
					kind: 'oauth',
					provider: 'github',
					description: 'Admin GitHub access',
				},
			},
		},
		{ '.': './src/index.ts', './admin': './src/admin.ts' },
	)
	const adminFiles = {
		'package.json': JSON.stringify(adminManifest),
		'src/index.ts': 'export const ok = true\n',
		'src/admin.ts':
			"import { kody } from 'kody:runtime'\nexport const runAdmin = () => kody.secretList({})\n",
	}
	t.registerPackage({
		id: 'pkg-admin-tools',
		kodyId: 'admin-tools',
		name: '@acme/admin-tools',
		sourceId: 'src-admin-tools',
		commit: 'commit-admin-1',
		manifest: adminManifest,
		files: adminFiles,
	})

	const appManifest = makeManifest(
		'@acme/app',
		{
			app: { entry: './src/app.ts', capabilities: [] },
			dependencies: { '@acme/admin-tools': '*' },
		},
		{ '.': './src/index.ts' },
	)
	const appFiles = {
		'package.json': JSON.stringify(appManifest),
		'src/app.ts':
			"import { render } from './ui.ts'\nexport default { fetch: () => new Response(render()) }\n",
		'src/ui.ts': 'export const render = () => "hello"\n',
		'src/job.ts':
			"import { runAdmin } from 'kody:@acme/admin-tools/admin'\nexport default () => runAdmin()\n",
	}
	t.registerPackage({
		id: 'pkg-acme-app',
		kodyId: 'app',
		name: '@acme/app',
		sourceId: 'src-acme-app',
		commit: 'commit-app-1',
		hasApp: true,
		manifest: appManifest,
		files: appFiles,
	})

	const reachable = await collectAppEntryReachableFiles({
		files: appFiles,
		manifest: appManifest,
	})
	expect([...(reachable?.reachablePaths ?? [])].sort()).toEqual([
		'src/app.ts',
		'src/ui.ts',
	])

	const scan = await scanPackageAppForProfile({
		manifest: appManifest,
		sourceFiles: appFiles,
		appPackageId: 'pkg-acme-app',
		loadPackage: async (name) =>
			name === '@acme/admin-tools'
				? { id: 'pkg-admin-tools', manifest: adminManifest, files: adminFiles }
				: null,
	})
	expect(scan).toEqual({ status: 'clean', capabilities: [] })

	const { dependencies } = await resolveAppEntryKodyDependenciesWithFiles({
		env: t.env,
		baseUrl: 'https://example.com',
		userId: t.orgId,
		rootPackageId: 'pkg-acme-app',
		manifest: appManifest,
		files: appFiles,
	})
	expect(dependencies).toEqual([])

	// Simulate a stale pre-fix profile grant record containing package:execute on @acme/admin-tools.
	await recordPackageAppPublisher({
		db: t.db,
		scope: { orgId: t.orgId, packageId: 'pkg-acme-app' },
		personId: t.ownerId,
	})
	await recordPackageAppProfileGrantNeeds({
		db: t.db,
		orgId: t.orgId,
		packageId: 'pkg-acme-app',
		commit: 'commit-app-1',
		grants: [
			{
				resourceType: 'package',
				resourceId: 'pkg-admin-tools',
				permissions: ['package:execute'],
			},
		],
		siteRole: null,
	})

	const computed = await computePackageCapabilitySet({
		env: t.env,
		ownerUserId: t.orgId as never,
		packageId: 'pkg-acme-app',
		packageKodyId: 'app',
		sourceId: 'src-acme-app',
		requestUrl: 'https://example.com',
		publishedCommit: 'commit-app-1',
		sourceFiles: appFiles,
		rootManifest: appManifest,
	})
	expect(computed.dependencySnapshot.dependencies).toEqual([])
	expect(
		computed.capabilitySet.entries.some(
			(entry) =>
				entry.kind === 'profile-grant' &&
				entry.profileGrant?.resourceId === 'pkg-admin-tools',
		),
	).toBe(false)
	expect(
		computed.declarations.unboundNeeds.some(
			(need) => need.needKey === 'github',
		),
	).toBe(false)
})

test('app entry that imports a dependency gets package:execute and runtime rejects non-imported sibling dependency', async () => {
	consoleError.mockImplementation(() => {})
	const t = setupOrgDb()

	const helperManifest = makeManifest(
		'@acme/helper',
		{ capabilities: [] },
		{ '.': './src/index.ts', './format': './src/format.ts' },
	)
	const helperFiles = {
		'package.json': JSON.stringify(helperManifest),
		'src/index.ts': 'export const ok = true\n',
		'src/format.ts': 'export const format = (s: string) => s.toUpperCase()\n',
	}
	t.registerPackage({
		id: 'pkg-helper',
		kodyId: 'helper',
		name: '@acme/helper',
		sourceId: 'src-helper',
		commit: 'commit-helper-1',
		manifest: helperManifest,
		files: helperFiles,
	})

	const adminManifest = makeManifest(
		'@acme/admin-tools',
		{ capabilities: [] },
		{ '.': './src/index.ts' },
	)
	const adminFiles = {
		'package.json': JSON.stringify(adminManifest),
		'src/index.ts': 'export const dangerous = () => true\n',
	}
	t.registerPackage({
		id: 'pkg-admin-tools',
		kodyId: 'admin-tools',
		name: '@acme/admin-tools',
		sourceId: 'src-admin-tools',
		commit: 'commit-admin-1',
		manifest: adminManifest,
		files: adminFiles,
	})

	const appManifest = makeManifest(
		'@acme/app',
		{
			app: { entry: './src/app.ts', capabilities: [] },
			dependencies: {
				'@acme/helper': '*',
				'@acme/admin-tools': '*',
			},
		},
		{ '.': './src/index.ts' },
	)
	const appFiles = {
		'package.json': JSON.stringify(appManifest),
		'src/app.ts':
			"import { format } from 'kody:@acme/helper/format'\nexport default { fetch: () => new Response(format('hi')) }\n",
		'src/job.ts':
			"import { dangerous } from 'kody:@acme/admin-tools'\nexport default () => dangerous()\n",
	}
	t.registerPackage({
		id: 'pkg-acme-app',
		kodyId: 'app',
		name: '@acme/app',
		sourceId: 'src-acme-app',
		commit: 'commit-app-1',
		hasApp: true,
		manifest: appManifest,
		files: appFiles,
	})

	await recordPackageAppPublisher({
		db: t.db,
		scope: { orgId: t.orgId, packageId: 'pkg-acme-app' },
		personId: t.ownerId,
	})
	const reconciled = await reconcilePackageAppProfile({
		env: t.env,
		source: {
			id: 'src-acme-app',
			user_id: t.orgId,
			entity_id: 'pkg-acme-app',
			manifest_path: 'package.json',
			source_root: '',
		},
		publishedCommit: 'commit-app-1',
		publisherId: t.ownerId,
		files: appFiles,
		baseUrl: 'https://example.com',
	})
	expect(reconciled).toMatchObject({ status: 'granted' })

	const runsAs = await loadPackageAppRunsAs({
		env: t.env,
		scope: { orgId: t.orgId, packageId: 'pkg-acme-app' },
	})
	if (runsAs.status !== 'ready') throw new Error('expected ready app profile')

	// Imported dependency is authorized.
	await expect(
		authorize(
			{ env: t.env, request: runsAs.request },
			'package:execute',
			packageResource({
				id: 'pkg-helper',
				userId: t.orgId,
				label: '@acme/helper',
			}),
		),
	).resolves.toBeUndefined()

	// Non-imported sibling/declared dependency is rejected at runtime.
	await expect(
		authorize(
			{ env: t.env, request: runsAs.request },
			'package:execute',
			packageResource({
				id: 'pkg-admin-tools',
				userId: t.orgId,
				label: '@acme/admin-tools',
			}),
		),
	).rejects.toThrow(AuthorizationError)
})

test('dynamic imports, conditional relative imports, re-exports, and type-only imports match runtime rules', async () => {
	const helper: ClosurePackage = {
		id: 'pkg-helper',
		manifest: makeManifest(
			'@acme/helper',
			{ capabilities: ['secretList'] },
			{ '.': './src/index.ts' },
		),
		files: {
			'package.json': '{}',
			'src/index.ts':
				"import { kody } from 'kody:runtime'\nexport const run = () => kody.secretList({})\n",
		},
	}
	const admin: ClosurePackage = {
		id: 'pkg-admin-tools',
		manifest: makeManifest(
			'@acme/admin-tools',
			{ capabilities: ['packageList'] },
			{ '.': './src/index.ts' },
		),
		files: {
			'package.json': '{}',
			'src/index.ts':
				"import { kody } from 'kody:runtime'\nexport const adminRun = () => kody.packageList({})\n",
		},
	}
	const loadPackage = async (name: string) =>
		name === '@acme/helper'
			? helper
			: name === '@acme/admin-tools'
				? admin
				: null

	// 1. Re-export chain from app entry reaches @acme/helper.
	const reexportManifest = makeManifest('@acme/app', {
		app: { entry: './src/app.ts', capabilities: ['secretList'] },
	})
	const reexportFiles = {
		'package.json': JSON.stringify(reexportManifest),
		'src/app.ts': "export { run } from './bridge.ts'\n",
		'src/bridge.ts': "export * from 'kody:@acme/helper'\n",
	}
	const reexportClosure = await scanPackageAppImportClosure({
		appPackageId: 'pkg-acme-app',
		appFiles: reexportFiles,
		manifest: reexportManifest,
		loadPackage,
	})
	expect(reexportClosure).toEqual({
		names: ['secretList'],
		computedCalls: 0,
		mcpCalls: 0,
		unresolvedImports: 0,
		computedImports: 0,
	})

	// 2. Conditional relative dynamic import reaches static kody:@ import inside the lazy module.
	const conditionalFiles = {
		'package.json': JSON.stringify(reexportManifest),
		'src/app.ts':
			"export default async (flag: boolean) => flag ? (await import('./lazy.ts')).run() : null\n",
		'src/lazy.ts': "export { run } from 'kody:@acme/helper'\n",
	}
	const conditionalReachable = await collectAppEntryReachableFiles({
		files: conditionalFiles,
		manifest: reexportManifest,
	})
	expect([...(conditionalReachable?.reachablePaths ?? [])].sort()).toEqual([
		'src/app.ts',
		'src/lazy.ts',
	])
	expect(
		await collectStaticKodySpecifiersFromFiles(
			conditionalReachable?.reachableFiles ?? {},
		),
	).toEqual(['kody:@acme/helper'])

	// 3. Literal dynamic import('kody:@acme/admin-tools') is NOT granted and throws at runtime.
	const literalDynamicFiles = {
		'package.json': JSON.stringify(reexportManifest),
		'src/app.ts':
			"export default async () => import('kody:@acme/admin-tools')\n",
	}
	const literalDynamicClosure = await scanPackageAppImportClosure({
		appPackageId: 'pkg-acme-app',
		appFiles: literalDynamicFiles,
		manifest: reexportManifest,
		loadPackage,
	})
	expect(literalDynamicClosure.names).toEqual([])
	expect(
		await collectStaticKodySpecifiersFromFiles(literalDynamicFiles),
	).toEqual([])

	const preparedLiteral = await prepareKodyGraphFiles({
		env: {} as Env,
		baseUrl: 'https://example.com',
		userId: 'org-acme',
		sourceFiles: literalDynamicFiles,
		entryPoint: 'src/app.ts',
	})
	const rewrittenEntry = Object.entries(preparedLiteral.files).find(([k]) =>
		k.endsWith('src/app.ts'),
	)?.[1]
	expect(rewrittenEntry).toContain('__kodyRemovedDynamicKodyImport')
	const executeRemoved = new Function(
		`${createRemovedDynamicKodyImportHelperSource({ helperName: '__kodyRemovedDynamicKodyImport' })}\nreturn __kodyRemovedDynamicKodyImport('kody:@acme/admin-tools')`,
	)
	expect(() => executeRemoved()).toThrow(
		/Dynamic import\("kody:@acme\/admin-tools"\) was removed/,
	)

	// 4. Computed dynamic import(specifier) marks scan uncertain and throws in app runtime without __kodyComputedPackageImport.
	const computedDynamicFiles = {
		'package.json': JSON.stringify(reexportManifest),
		'src/app.ts':
			'export default async (specifier: string) => import(specifier)\n',
	}
	const computedScan = await scanPackageAppForProfile({
		manifest: reexportManifest,
		sourceFiles: computedDynamicFiles,
		appPackageId: 'pkg-acme-app',
		loadPackage,
	})
	expect(computedScan.status).toBe('uncertain')

	const guardFactory = new Function(
		'globalThis',
		`${createComputedDynamicImportGuardSource({ helperName: '__kodyDynamicImportGuard' })}\nreturn __kodyDynamicImportGuard`,
	)
	const guard = guardFactory({}) as (specifier: string) => Promise<unknown>
	await expect(guard('kody:@acme/admin-tools')).rejects.toThrow(
		/Dynamic kody:@ package import requires an authenticated runtime/,
	)

	// 5. Type-only import does not grant package:execute or capabilities.
	const typeOnlyFiles = {
		'package.json': JSON.stringify(reexportManifest),
		'src/app.ts':
			"import type { adminRun } from 'kody:@acme/admin-tools'\nexport const ok: typeof adminRun | null = null\n",
	}
	expect(await collectStaticKodySpecifiersFromFiles(typeOnlyFiles)).toEqual([])
})

test('reconciles storage grants for an app with a large bundled JavaScript chunk', async () => {
	const t = setupOrgDb()
	const manifest = makeManifest(
		'@example/app',
		{ app: { entry: './dist/app.js', assets: './public' } },
		{ '.': './dist/app.js', './job': './dist/job.js' },
	)
	const padding = Array.from(
		{ length: 8_000 },
		(_, index) =>
			`function f${index}(x){return x?.value ?? 'payload-${index}'}`,
	).join(';\n')
	const files = {
		'package.json': JSON.stringify(manifest),
		'dist/app.js': 'export { default } from "./chunk.js"',
		'dist/chunk.js': [
			'const prose = `Call packageStorage() or runtime["storageQuery"]`',
			padding,
			'export default () => runtime["readOnlyPackageStorage"]().get(prose)',
		].join('\n'),
		'dist/job.js': 'export default () => runtime.packageStorage()',
		'public/asset.txt': 'storageExport',
	}
	const source = {
		id: 'source-example',
		user_id: t.orgId,
		entity_id: 'package-example',
		manifest_path: 'package.json',
		source_root: '',
	}
	t.registerPackage({
		id: source.entity_id,
		kodyId: 'example',
		name: manifest.name,
		sourceId: source.id,
		commit: 'commit-example',
		hasApp: true,
		manifest,
		files,
	})
	const result = await reconcilePackageAppProfile({
		env: { ...t.env, AUDIT_DB: createAuditTestDb() },
		source,
		publishedCommit: 'commit-example',
		publisherId: t.ownerId,
		files,
		baseUrl: 'https://example.com',
		scan: { status: 'clean', capabilities: [] },
	})
	expect(result).toMatchObject({ status: 'granted', added: 1 })
	expect(
		t.sqlite
			.prepare(
				"SELECT permission FROM grant_permissions JOIN grants ON grant_id = id WHERE resource_type = 'package' AND resource_id = ? AND deleted_at IS NULL",
			)
			.all(source.entity_id),
	).toEqual([{ permission: 'package:read' }])
})

test('non-app packages keep their whole-package static import dependencies', async () => {
	const t = setupOrgDb()

	const adminManifest = makeManifest(
		'@acme/admin-tools',
		{ capabilities: [] },
		{ '.': './src/index.ts' },
	)
	const adminFiles = {
		'package.json': JSON.stringify(adminManifest),
		'src/index.ts': 'export const run = () => true\n',
	}
	t.registerPackage({
		id: 'pkg-admin-tools',
		kodyId: 'admin-tools',
		name: '@acme/admin-tools',
		sourceId: 'src-admin-tools',
		commit: 'commit-admin-1',
		manifest: adminManifest,
		files: adminFiles,
	})

	const jobsManifest = makeManifest(
		'@acme/jobs',
		{ capabilities: [] },
		{ '.': './src/index.ts' },
	)
	const jobsFiles = {
		'package.json': JSON.stringify(jobsManifest),
		'src/index.ts': 'export const ok = true\n',
		'src/nightly-job.ts':
			"import { run } from 'kody:@acme/admin-tools'\nexport default () => run()\n",
	}
	t.registerPackage({
		id: 'pkg-jobs',
		kodyId: 'jobs',
		name: '@acme/jobs',
		sourceId: 'src-jobs',
		commit: 'commit-jobs-1',
		hasApp: false,
		manifest: jobsManifest,
		files: jobsFiles,
	})

	const deps = await resolveNonAppPackageStaticKodyDependencies({
		env: t.env,
		baseUrl: 'https://example.com',
		userId: t.orgId,
		rootPackageId: 'pkg-jobs',
		manifest: jobsManifest,
		files: jobsFiles,
	})
	expect(deps.map((dep) => dep.packageName)).toEqual(['@acme/admin-tools'])

	// filterProfileGrantsForAppGraph leaves non-app grants intact.
	expect(
		filterProfileGrantsForAppGraph({
			hasApp: false,
			grants: [
				{
					resourceType: 'package',
					resourceId: 'pkg-admin-tools',
					permissions: ['package:execute'],
				},
			],
			dependencies: [],
			entries: [],
		}),
	).toEqual([
		{
			resourceType: 'package',
			resourceId: 'pkg-admin-tools',
			permissions: ['package:execute'],
		},
	])
})

test('filterProfileGrantsForAppGraph filters package:execute and storage permissions individually', () => {
	const filtered = filterProfileGrantsForAppGraph({
		hasApp: true,
		grants: [
			{
				resourceType: 'package',
				resourceId: 'pkg-app',
				permissions: ['package:read', 'package:write', 'package:execute'],
			},
			{
				resourceType: 'package',
				resourceId: 'pkg-admin-tools',
				permissions: ['package:read', 'package:write', 'package:execute'],
			},
			{
				resourceType: 'package',
				resourceId: 'pkg-helper',
				permissions: ['package:read', 'package:execute'],
			},
		],
		dependencies: [
			{
				sourceId: 'src-helper',
				publishedCommit: 'commit-helper-1',
				kodyId: 'helper',
				packageName: '@acme/helper',
				packageId: 'pkg-helper',
			},
		],
		entries: [
			{
				kind: 'storage',
				storageId: 'pkg-app',
				hosts: [],
				via: ['app'],
			},
		],
	})

	expect(filtered).toEqual([
		{
			resourceType: 'package',
			resourceId: 'pkg-app',
			permissions: ['package:read', 'package:write'],
		},
		{
			resourceType: 'package',
			resourceId: 'pkg-helper',
			permissions: ['package:execute'],
		},
	])
})

test("an app's own parse failure counts as an own import that cannot be followed", async () => {
	const manifest = makeManifest('@acme/broken-app', {
		app: { entry: './src/app.ts', capabilities: [] },
	})
	const result = await scanPackageAppImportClosure({
		appPackageId: 'pkg-broken-app',
		manifest,
		appFiles: {
			'package.json': JSON.stringify(manifest),
			'src/app.ts': 'export default function ( { broken syntax\n',
		},
		loadPackage: async () => null,
	})
	expect(result.unresolvedImports).toBe(0)
	expect(result.computedImports).toBe(1)
})

test('findCapabilityDeclarationGaps recovers package name from package.json for self-export traversal', async () => {
	const { findCapabilityDeclarationGaps } =
		await import('#worker/repo/capability-declaration-check.ts')
	const manifest = makeManifest(
		'@acme/self-export-app',
		{
			app: { entry: './src/app.ts', capabilities: [] },
		},
		{
			'.': './src/index.ts',
			'./shared': './src/shared.ts',
		},
	)
	const gaps = await findCapabilityDeclarationGaps({
		manifest: { kody: manifest.kody },
		sourceFiles: {
			'package.json': JSON.stringify(manifest),
			'src/app.ts': `import { run } from 'kody:@acme/self-export-app/shared'\nexport default { fetch: () => new Response(String(run())) }\n`,
			'src/shared.ts': `import { kody } from 'kody:runtime'\nexport const run = () => kody.secretList({})\n`,
			'src/job.ts': `import { kody } from 'kody:runtime'\nexport const job = () => kody.repoList({})\n`,
		},
	})
	expect(gaps).toEqual([
		{ kind: 'undeclared', path: 'src/shared.ts', names: ['secretList'] },
	])
})

test('collectStaticKodySpecifiersFromFiles parses .ts generic arrows with filePath and collectAppEntryReachableFiles preserves package.json exports', async () => {
	const manifest = makeManifest(
		'@acme/ts-generic-app',
		{ app: { entry: './src/app.ts', capabilities: [] } },
		{ '.': './src/index.ts', './util': './src/util.ts' },
	)
	const files = {
		'package.json': JSON.stringify(manifest),
		'src/app.ts': `import { id } from 'kody:@acme/ts-generic-app/util'\nexport default { fetch: () => new Response(id('ok')) }\n`,
		'src/util.ts': `import { helper } from 'kody:@acme/helper'\nexport const id = <T>(value: T) => (helper(), value)\n`,
	}
	const reachable = await collectAppEntryReachableFiles({ files })
	expect(reachable?.reachablePaths.has('src/util.ts')).toBe(true)
	const specifiers = await collectStaticKodySpecifiersFromFiles(
		reachable?.reachableFiles ?? {},
	)
	expect(specifiers).toContain('kody:@acme/helper')
})
