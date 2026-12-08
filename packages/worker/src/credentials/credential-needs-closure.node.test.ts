import { beforeEach, expect, test, vi } from 'vitest'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import type { StagedCredentialImport } from '#worker/package-runtime/module-graph-workspace.ts'
import {
	buildPublishedBundleArtifactKvKey,
	type PublishedBundleArtifact,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'

const mocks = vi.hoisted(() => ({
	kv: new Map<string, unknown>(),
	artifacts: new Map<string, PublishedBundleArtifact>(),
	packages: new Map<string, { userId: string; sourceId: string }>(),
	redirects: new Map<string, string>(),
	sources: new Map<
		string,
		{
			id: string
			user_id: string
			published_commit: string | null
			entity_id?: string
			manifest_path?: string
			source_root?: string
		}
	>(),
	manifests: new Map<string, unknown>(),
	snapshots: new Map<string, Record<string, string>>(),
	artifactInvalidationCutoffs: new Map<string, string>(),
	supplierFlag: vi.fn(async () => false),
	reachability: vi.fn(),
}))

vi.mock(
	'#worker/package-runtime/module-graph-workspace.ts',
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import('#worker/package-runtime/module-graph-workspace.ts')
			>()
		return {
			...actual,
			collectReachableSourceFilePaths: (
				...args: Parameters<typeof actual.collectReachableSourceFilePaths>
			) => {
				mocks.reachability(...args)
				return actual.collectReachableSourceFilePaths(...args)
			},
		}
	},
)

vi.mock('./credential-suppliers-flag.ts', () => ({
	isPackageCredentialSuppliersEnabled: mocks.supplierFlag,
}))

vi.mock(
	'#worker/package-runtime/published-runtime-artifacts.ts',
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import('#worker/package-runtime/published-runtime-artifacts.ts')
		>()),
		readPublishedBundleArtifact: async ({ kvKey }: { kvKey: string }) =>
			mocks.artifacts.get(kvKey) ?? null,
		readPublishedCredentialNeeds: async (input: {
			sourceId: string
			publishedCommit: string
		}) => mocks.kv.get(`${input.sourceId}:${input.publishedCommit}`) ?? null,
		writePublishedCredentialNeeds: async (input: {
			sourceId: string
			publishedCommit: string
			needs: unknown
		}) => {
			mocks.kv.set(`${input.sourceId}:${input.publishedCommit}`, input.needs)
		},
		readPublishedSourceSnapshot: async (input: {
			sourceId: string
			publishedCommit: string
		}) => {
			const files = mocks.snapshots.get(
				`${input.sourceId}:${input.publishedCommit}`,
			)
			return files ? { files } : null
		},
	}),
)

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageByName: async (
		_db: unknown,
		input: { userId: string; name: string },
	) => {
		const row = mocks.packages.get(input.name)
		return row && row.userId === input.userId ? row : null
	},
	findSavedPackageIdByOwnerRedirect: async (
		_db: unknown,
		input: { ref: string },
	) => mocks.redirects.get(input.ref) ?? null,
	getSavedPackageById: async (
		_db: unknown,
		input: { userId: string; packageId: string },
	) => {
		const row = mocks.packages.get(input.packageId)
		return row && row.userId === input.userId
			? { ...row, name: input.packageId }
			: null
	},
}))

vi.mock('#worker/identity/user-lookup.ts', () => ({
	findPublicOwnerIdentityByHandle: async (input: { handle: string }) =>
		input.handle === 'formerly' ? { ownerId: 'old-org' } : null,
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: async (_db: unknown, id: string) =>
		mocks.sources.get(id) ?? null,
	listEntitySourcesByIds: async (_db: unknown, ids: ReadonlyArray<string>) =>
		ids.flatMap((id) => {
			const row = mocks.sources.get(id)
			return row ? [row] : []
		}),
}))

vi.mock('#worker/repo/published-source.ts', () => ({
	PublishedSourceUnavailableError: class extends Error {},
	loadPublishedEntitySource: async (input: {
		sourceId: string
		source: { published_commit: string }
	}) => ({
		files:
			mocks.snapshots.get(
				`${input.sourceId}:${input.source.published_commit}`,
			) ?? {},
		invalidateArtifactsBefore: mocks.artifactInvalidationCutoffs.get(
			`${input.sourceId}:${input.source.published_commit}`,
		),
	}),
	loadPublishedEntityManifest: async (input: { sourceId: string }) => ({
		manifest: mocks.manifests.get(input.sourceId),
	}),
}))

const {
	computeCredentialNeedsForPublishOrBackfill,
	computePublishedSourceCredentialNeedsForPublish,
	loadPublishedCredentialNeeds,
	packageSourceFiles,
	preparePinnedStagedCredentialNeeds,
	recomputeCredentialNeedsForEnforcementRetry,
	storePublishedCredentialNeeds,
} = await import('./credential-needs-closure.ts')

const env = { APP_DB: {} } as unknown as Env

function manifest(
	name: string,
	credentials: AuthoredPackageJson['kody']['credentials'],
) {
	return {
		name,
		exports: { '.': './index.ts' },
		kody: { description: 'x', credentials },
	} as unknown as AuthoredPackageJson
}

function addPackage(input: {
	name: string
	sourceId: string
	commit: string
	credentials?: AuthoredPackageJson['kody']['credentials']
	storedNeeds?: unknown
	files?: Record<string, string>
}) {
	mocks.packages.set(input.name, { userId: 'org-1', sourceId: input.sourceId })
	mocks.sources.set(input.sourceId, {
		id: input.sourceId,
		entity_id: `package-${input.sourceId}`,
		user_id: 'org-1',
		published_commit: input.commit,
		manifest_path: 'package.json',
		source_root: '/',
	})
	mocks.manifests.set(input.sourceId, manifest(input.name, input.credentials))
	if (input.storedNeeds !== undefined) {
		mocks.kv.set(`${input.sourceId}:${input.commit}`, input.storedNeeds)
	}
	if (input.files) {
		mocks.snapshots.set(`${input.sourceId}:${input.commit}`, input.files)
	}
}

function snapshotFiles(value: AuthoredPackageJson, entry = 'export default 1') {
	return { 'package.json': JSON.stringify(value), 'index.ts': entry }
}

beforeEach(() => {
	mocks.artifacts.clear()
	mocks.reachability.mockClear()
	mocks.kv.clear()
	mocks.packages.clear()
	mocks.redirects.clear()
	mocks.sources.clear()
	mocks.manifests.clear()
	mocks.snapshots.clear()
	mocks.artifactInvalidationCutoffs.clear()
	mocks.supplierFlag.mockReset()
	mocks.supplierFlag.mockResolvedValue(false)
})

test('a stored pre-migration closure includes verification and challenge needs without republishing', async () => {
	addPackage({
		name: '@org/app',
		sourceId: 'app',
		commit: 'c1',
		storedNeeds: [],
	})
	const app = manifest('@org/app', {
		verify: { kind: 'secret', description: 'Explicit verification Key' },
	})
	app.kody.webhooks = [
		{
			name: 'incoming',
			export: './hook',
			verification: {
				type: 'hmac-sha1',
				header: 'x-signature',
				encoding: 'base64',
				secretName: 'verify',
			},
			challenge: {
				type: 'subscription-challenge',
				method: 'GET',
				challenge: { in: 'query', key: 'token' },
				prove: {
					kind: 'verify-token',
					in: 'query',
					key: 'proof',
					secretName: 'challenge-key',
				},
				respond: { as: 'text' },
			},
		},
	]
	const computed = await computeCredentialNeedsForPublishOrBackfill({
		env,
		userId: 'org-1',
		manifest: app,
		files: {},
	})
	expect(computed.needs).toMatchObject([
		{
			key: 'challenge-key',
			kind: 'secret',
			description: 'Key for webhook verification or subscription challenges.',
		},
		{ key: 'verify', kind: 'secret', description: 'Explicit verification Key' },
	])
	mocks.manifests.set('app', app)
	mocks.kv.set('app:c1', [computed.needs[1]])
	expect(
		await loadPublishedCredentialNeeds({
			env,
			userId: 'org-1',
			sourceId: 'app',
		}),
	).toEqual(computed.needs)
})

test('publish stores own needs plus each imported package closure, and reads it back', async () => {
	addPackage({
		name: '@acme/triage',
		sourceId: 'src-triage',
		commit: 'c1',
		storedNeeds: [
			{
				key: 'linear',
				kind: 'mcp',
				provider: 'linear',
				description: 'Linear.',
				multiple: false,
				from: '@acme/linear-tools',
			},
		],
	})
	addPackage({
		name: '@acme/notify',
		sourceId: 'src-notify',
		commit: 'c2',
		// Published before closures were stored: its own needs stand in.
		credentials: { resend: { kind: 'secret', description: 'Email.' } },
	})
	const files = {
		'index.ts': [
			"import triage from 'kody:@acme/triage'",
			"import notify from 'kody:@acme/notify/send'",
			"import self from 'kody:@acme/app/other'",
			"import missing from 'kody:@acme/missing'",
			'export default () => [triage, notify, self, missing]',
		].join('\n'),
	}
	await storePublishedCredentialNeeds({
		env,
		source: {
			id: 'src-app',
			user_id: 'org-1',
			entity_kind: 'package',
			manifest_path: 'package.json',
			source_root: '/',
		} as never,
		publishedCommit: 'c3',
		files: {
			...files,
			'package.json': JSON.stringify({
				name: '@acme/app',
				exports: { '.': './index.ts' },
				kody: {
					description: 'App.',
					credentials: { github: { kind: 'oauth', description: 'Repos.' } },
				},
			}),
		},
	})
	const expected = [
		{
			key: 'github',
			kind: 'oauth',
			provider: 'github',
			description: 'Repos.',
			multiple: false,
		},
		{
			key: 'linear',
			kind: 'mcp',
			provider: 'linear',
			description: 'Linear.',
			multiple: false,
			from: '@acme/linear-tools',
		},
		{
			key: 'resend',
			kind: 'secret',
			provider: 'resend',
			description: 'Email.',
			multiple: false,
			from: '@acme/notify',
		},
	]
	expect(mocks.kv.get('src-app:c3')).toEqual(expected)
	mocks.sources.set('src-app', {
		id: 'src-app',
		user_id: 'org-1',
		published_commit: 'c3',
	})
	expect(
		await loadPublishedCredentialNeeds({
			env,
			userId: 'org-1',
			sourceId: 'src-app',
		}),
	).toEqual(expected)
	expect(
		await loadPublishedCredentialNeeds({
			env,
			userId: 'org-2',
			sourceId: 'src-app',
		}),
	).toEqual([])
})

test('pinned closures preserve supplier and required status on readback', async () => {
	mocks.supplierFlag.mockResolvedValue(true)
	addPackage({
		name: '@fixture/dependency',
		sourceId: 'src-dependency',
		commit: 'c1',
		storedNeeds: [
			{
				key: 'calendar',
				provider: 'calendar',
				description: 'Visitor calendar.',
				multiple: false,
				supplier: 'executor',
				required: false,
			},
		],
	})
	addPackage({
		name: '@fixture/root',
		sourceId: 'src-root',
		commit: 'c2',
	})
	await storePublishedCredentialNeeds({
		env,
		source: {
			id: 'src-root',
			user_id: 'org-1',
			entity_kind: 'package',
			manifest_path: 'package.json',
			source_root: '/',
		} as never,
		publishedCommit: 'c2',
		files: {
			'package.json': JSON.stringify({
				name: '@fixture/root',
				exports: { '.': './index.ts' },
				kody: { description: 'Root.' },
			}),
			'index.ts': "import dependency from 'kody:@fixture/dependency'",
		},
	})
	expect(mocks.kv.get('src-root:c2')).toEqual([
		expect.objectContaining({
			key: 'calendar',
			supplier: 'executor',
			required: false,
			from: '@fixture/dependency',
		}),
	])
	await expect(
		loadPublishedCredentialNeeds({
			env,
			userId: 'org-1',
			sourceId: 'src-root',
		}),
	).resolves.toEqual([
		expect.objectContaining({
			key: 'calendar',
			supplier: 'executor',
			required: false,
			from: '@fixture/dependency',
		}),
	])
	mocks.supplierFlag.mockResolvedValue(false)
	await expect(
		loadPublishedCredentialNeeds({
			env,
			userId: 'org-1',
			sourceId: 'src-root',
		}),
	).resolves.toEqual([
		{
			key: 'calendar',
			provider: 'calendar',
			description: 'Visitor calendar.',
			multiple: false,
			from: '@fixture/dependency',
		},
	])
})

test('published visitor needs cannot reference publisher-supplied credentials', async () => {
	mocks.supplierFlag.mockResolvedValue(true)
	const packageManifest = {
		...manifest('@fixture/app', {
			database: {
				description: 'Publisher database.',
				supplier: 'publisher',
			},
		}),
		kody: {
			...manifest('@fixture/app', undefined).kody,
			credentials: {
				database: {
					description: 'Publisher database.',
					supplier: 'publisher',
				},
			},
			app: {
				entry: './server.ts',
				visitorNeeds: {
					database: {
						description: 'Read your database.',
						credential: 'database',
					},
				},
			},
		},
	} as unknown as AuthoredPackageJson
	const closure = await computeCredentialNeedsForPublishOrBackfill({
		env,
		userId: 'org-1',
		manifest: packageManifest,
		files: { 'index.ts': 'export default {}' },
	})
	expect(closure.conflicts).toContain(
		'kody.app.visitorNeeds.database cannot reference publisher-supplied credential need "database".',
	)
})

test('a dependency that declares the same key with another kind is a conflict', async () => {
	addPackage({
		name: '@acme/gh-pat',
		sourceId: 'src-pat',
		commit: 'c1',
		credentials: { github: { kind: 'secret', description: 'PAT.' } },
	})
	const { conflicts } = await computeCredentialNeedsForPublishOrBackfill({
		env,
		userId: 'org-1',
		manifest: manifest('@acme/app', {
			github: { kind: 'oauth', description: 'Repos.' },
		}),
		files: { 'index.ts': "import pat from 'kody:@acme/gh-pat'" },
	})
	expect(conflicts).toHaveLength(1)
})

test('supplierSemanticsEnabled is reused through dependency recursion (KODY-BT)', async () => {
	mocks.supplierFlag.mockResolvedValue(true)
	addPackage({
		name: '@acme/leaf',
		sourceId: 'src-leaf',
		commit: 'c1',
		credentials: { openai: { kind: 'secret', description: 'OpenAI.' } },
	})
	addPackage({
		name: '@acme/mid',
		sourceId: 'src-mid',
		commit: 'c1',
		files: { 'index.ts': "import leaf from 'kody:@acme/leaf'" },
	})
	await computeCredentialNeedsForPublishOrBackfill({
		env,
		userId: 'org-1',
		manifest: manifest('@acme/root', undefined),
		files: { 'index.ts': "import mid from 'kody:@acme/mid'" },
		supplierSemanticsEnabled: false,
	})
	expect(mocks.supplierFlag).not.toHaveBeenCalled()
})

test('a published reader requires a stored closure even when source is available', async () => {
	addPackage({
		name: '@acme/connector',
		sourceId: 'src-connector',
		commit: 'c1',
		credentials: { github: { kind: 'oauth', description: 'Repos.' } },
	})
	addPackage({
		name: '@acme/bridge',
		sourceId: 'src-bridge',
		commit: 'c2',
		files: { 'index.ts': "import c from 'kody:@acme/connector'" },
	})
	const input = { env, userId: 'org-1', sourceId: 'src-bridge' }
	await expect(loadPublishedCredentialNeeds(input)).rejects.toThrow(
		'Ask the package owner to republish the package.',
	)
	const computed = await computePublishedSourceCredentialNeedsForPublish(input)
	expect(computed).toEqual([
		{
			key: 'github',
			kind: 'oauth',
			provider: 'github',
			description: 'Repos.',
			multiple: false,
			from: '@acme/connector',
		},
	])
	mocks.kv.set('src-bridge:c2', computed)
	await expect(loadPublishedCredentialNeeds(input)).resolves.toEqual(computed)
})

test('the enforcement retry reads dependencies from their current stored closures', async () => {
	addPackage({
		name: '@fixture/root',
		sourceId: 'root',
		commit: 'c1',
		storedNeeds: [],
		files: { 'index.ts': "import dep from 'kody:@fixture/dep'" },
	})
	addPackage({
		name: '@fixture/dep',
		sourceId: 'dep',
		commit: 'c2',
		credentials: { calendar: { kind: 'secret', description: 'Calendar.' } },
		files: { 'index.ts': 'export default {}' },
	})
	const input = { env, userId: 'org-1', sourceId: 'root' }
	await expect(loadPublishedCredentialNeeds(input)).resolves.toEqual([])
	await expect(
		recomputeCredentialNeedsForEnforcementRetry(input),
	).rejects.toThrow('Ask the package owner to republish the package.')
	mocks.kv.set('dep:c2', [
		{
			key: 'calendar',
			kind: 'secret',
			provider: 'calendar',
			description: 'Calendar.',
			multiple: false,
		},
	])
	await expect(
		recomputeCredentialNeedsForEnforcementRetry(input),
	).resolves.toEqual([
		expect.objectContaining({ key: 'calendar', from: '@fixture/dep' }),
	])
	await expect(loadPublishedCredentialNeeds(input)).resolves.toEqual([])
})

test('an import cycle between unstored closures ends', async () => {
	addPackage({
		name: '@acme/a',
		sourceId: 'src-a',
		commit: 'c1',
		credentials: { linear: { kind: 'mcp', description: 'Linear.' } },
		files: { 'index.ts': "import b from 'kody:@acme/b'" },
	})
	addPackage({
		name: '@acme/b',
		sourceId: 'src-b',
		commit: 'c1',
		files: { 'index.ts': "import a from 'kody:@acme/a'" },
	})
	expect(
		await computePublishedSourceCredentialNeedsForPublish({
			env,
			userId: 'org-1',
			sourceId: 'src-a',
		}),
	).toEqual([
		{
			key: 'linear',
			kind: 'mcp',
			provider: 'linear',
			description: 'Linear.',
			multiple: false,
		},
	])
})

test('package files come out source-root relative from either publish shape', () => {
	const source = {
		manifest_path: 'packages/demo/package.json',
		source_root: '/packages/demo/',
	}
	expect(
		packageSourceFiles({
			source,
			files: {
				'packages/demo/package.json': '{}',
				'packages/demo/src/index.ts': 'demo',
				'packages/other/src/index.ts': 'other',
			},
		}),
	).toEqual({
		files: { 'package.json': '{}', 'src/index.ts': 'demo' },
		manifestContent: '{}',
	})
	expect(
		packageSourceFiles({
			source,
			files: { 'package.json': '{}', 'src/index.ts': 'demo' },
		}),
	).toEqual({
		files: { 'package.json': '{}', 'src/index.ts': 'demo' },
		manifestContent: '{}',
	})
	expect(
		packageSourceFiles({
			source: { manifest_path: 'package.json', source_root: '/' },
			files: { 'package.json': '{}' },
		}).manifestContent,
	).toBe('{}')
})

test('a nested package stores only its own imports from a repo-relative snapshot', async () => {
	addPackage({
		name: '@acme/connector',
		sourceId: 'src-connector',
		commit: 'c1',
		credentials: { github: { kind: 'oauth', description: 'Repos.' } },
	})
	addPackage({
		name: '@acme/mailer',
		sourceId: 'src-mailer',
		commit: 'c1',
		credentials: { resend: { kind: 'secret', description: 'Email.' } },
	})
	await storePublishedCredentialNeeds({
		env,
		source: {
			id: 'src-demo',
			user_id: 'org-1',
			entity_kind: 'package',
			manifest_path: 'packages/demo/package.json',
			source_root: '/packages/demo/',
		} as never,
		publishedCommit: 'c9',
		files: {
			'packages/demo/package.json': JSON.stringify({
				name: '@acme/demo',
				exports: { '.': './index.ts' },
				kody: { description: 'Demo.' },
			}),
			'packages/demo/index.ts': "import c from 'kody:@acme/connector'",
			'packages/other/index.ts': "import m from 'kody:@acme/mailer'",
		},
	})
	expect(mocks.kv.get('src-demo:c9')).toEqual([
		expect.objectContaining({ key: 'github', from: '@acme/connector' }),
	])
})

test('staged credential needs use verified pins and still resolve uncovered imports', async () => {
	const makeNeed = (key: string) => ({
		key,
		kind: 'secret',
		provider: key,
		description: key,
		multiple: false,
	})
	addPackage({
		name: '@acme/dependency',
		sourceId: 'src-dep',
		commit: 'd2',
		storedNeeds: [makeNeed('new')],
		files: snapshotFiles(
			manifest('@acme/dependency', {
				new: { kind: 'secret', description: 'New.' },
			}),
		),
	})
	addPackage({
		name: '@acme/uncovered',
		sourceId: 'src-extra',
		commit: 'e1',
		storedNeeds: [makeNeed('uncovered')],
		files: snapshotFiles(
			manifest('@acme/uncovered', {
				uncovered: { kind: 'secret', description: 'Uncovered.' },
			}),
		),
	})
	mocks.kv.set('src-dep:d1', [makeNeed('old')])
	mocks.snapshots.set(
		'src-dep:d1',
		snapshotFiles(
			manifest('@acme/dependency', {
				old: { kind: 'secret', description: 'Old.' },
			}),
		),
	)
	const stageInput = {
		env,
		source: {
			id: 'src-root',
			user_id: 'org-1',
			entity_kind: 'package',
			manifest_path: 'package.json',
			source_root: '/',
		} as never,
		files: {
			'package.json': JSON.stringify(manifest('@acme/root', undefined)),
			'index.ts': "import dep from 'kody:@acme/dependency'",
			'unbundled.ts': "import extra from 'kody:@acme/uncovered'",
		},
	}
	const verify = (publishedCommit: string) =>
		preparePinnedStagedCredentialNeeds({
			...stageInput,
			stagedDependencyPins: new Map([
				['@acme/dependency', { sourceId: 'src-dep', publishedCommit }],
			]),
		})
	const first = await verify('d1')
	expect(first.needs.map(({ key }) => key)).toEqual(['old', 'uncovered'])
	expect(await verify('d1')).toEqual(first)
	const second = await verify('d2')
	expect(second.needs.map(({ key }) => key)).toEqual(['new', 'uncovered'])
	expect(second.digest).not.toBe(first.digest)
	await expect(verify('missing')).rejects.toThrow(
		'Republish "@acme/dependency"',
	)
	mocks.packages.delete('@acme/uncovered')
	await expect(verify('d1')).rejects.toThrow(
		'Dependency "@acme/uncovered" is unavailable',
	)
})

test('a transitive staging pin preserves its importer supplier override unless the root also imports it', async () => {
	mocks.supplierFlag.mockResolvedValue(true)
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Calendar.',
		multiple: false,
	}
	addPackage({
		name: '@acme/wrapper',
		sourceId: 'src-wrapper',
		commit: 'w1',
		storedNeeds: [{ ...need, supplier: 'publisher' }],
		files: snapshotFiles(
			manifest('@acme/wrapper', {
				calendar: {
					kind: 'secret',
					description: 'Calendar.',
					supplier: 'publisher',
				},
			}),
			"export { default } from 'kody:@acme/nested'",
		),
	})
	addPackage({
		name: '@acme/nested',
		sourceId: 'src-nested',
		commit: 'n2',
		storedNeeds: [{ ...need, supplier: 'publisher' }],
	})
	mocks.kv.set('src-nested:n1', [
		{ ...need, supplier: 'executor', required: true },
	])
	mocks.snapshots.set(
		'src-nested:n1',
		snapshotFiles(
			manifest('@acme/nested', {
				calendar: {
					kind: 'secret',
					description: 'Calendar.',
					supplier: 'executor',
				},
			}),
		),
	)
	const source = {
		id: 'src-root',
		user_id: 'org-1',
		entity_kind: 'package',
		manifest_path: 'package.json',
		source_root: '/',
	} as never
	const stagedDependencyPins = new Map([
		['@acme/wrapper', { sourceId: 'src-wrapper', publishedCommit: 'w1' }],
		[
			'@acme/nested',
			{
				sourceId: 'src-nested',
				publishedCommit: 'n1',
				transitive: true as const,
			},
		],
	])
	const files = {
		'package.json': JSON.stringify(manifest('@acme/root', undefined)),
		'index.ts': "import wrapper from 'kody:@acme/wrapper'",
	}
	const rebuildExport = async () => [
		{
			importer: null,
			specifier: 'kody:@acme/nested',
			pin: { sourceId: 'src-nested', publishedCommit: 'n1' },
		},
	]
	await expect(
		preparePinnedStagedCredentialNeeds({
			env,
			source,
			files,
			stagedDependencyPins,
			rebuildExport,
		}),
	).resolves.toMatchObject({
		needs: [
			expect.objectContaining({
				key: 'calendar',
				supplier: 'publisher',
				from: '@acme/wrapper',
			}),
		],
	})
	await expect(
		preparePinnedStagedCredentialNeeds({
			env,
			source,
			stagedDependencyPins,
			rebuildExport,
			files: {
				...files,
				'unbundled.ts': "import nested from 'kody:@acme/nested'",
			},
		}),
	).rejects.toThrow('Staged credential needs conflict with a dependency.')
})

test('an uncovered export must verify at the observed revision even if the root export already verified', async () => {
	const wrapper = {
		...manifest('@acme/wrapper', undefined),
		exports: { '.': './index.ts', './report': './report.ts' },
	}
	addPackage({
		name: wrapper.name,
		sourceId: 'wrapper',
		commit: 'w2',
		files: snapshotFiles(wrapper),
	})
	const exact = {
		...snapshotFiles(wrapper),
		'report.ts': "export { default } from 'kody:@acme/report-auth'",
	}
	mocks.snapshots.set('wrapper:w1', exact)
	mocks.kv.set('wrapper:w1', [])
	addPackage({
		name: '@acme/report-auth',
		sourceId: 'report-auth',
		commit: 'n2',
		files: snapshotFiles(
			manifest('@acme/report-auth', {
				newToken: { kind: 'secret', description: 'Current token.' },
			}),
		),
	})
	mocks.snapshots.set(
		'report-auth:n1',
		snapshotFiles({
			...manifest('@acme/report-auth', {
				reportToken: { kind: 'secret', description: 'Observed token.' },
			}),
			exports: { '.': './index.ts', './audit': './index.ts' },
		}),
	)
	const historicalEdge = {
		importer: null,
		specifier: 'kody:@acme/report-auth',
		pin: { sourceId: 'report-auth', publishedCommit: 'n1' },
	}
	const identity = {
		kind: 'importable-module' as const,
		sourceId: 'wrapper',
		publishedCommit: 'w1',
		artifactName: './report',
		entryPoint: 'report.ts',
	}
	const key = buildPublishedBundleArtifactKvKey(identity)
	mocks.artifacts.set(key, {
		...identity,
		version: 1,
		mainModule: 'report.js',
		modules: { 'report.js': 'export default 1' },
		dependencies: [],
		credentialImports: [historicalEdge],
		packageContext: null,
		createdAt: '2026-05-01T00:00:00.000Z',
	})
	const rebuildExport =
		vi.fn<() => Promise<Array<StagedCredentialImport> | null>>()
	const verify = (reusedArtifact?: StagedCredentialImport) =>
		preparePinnedStagedCredentialNeeds({
			env,
			source: {
				id: 'root',
				user_id: 'org-1',
				entity_kind: 'package',
				manifest_path: 'package.json',
				source_root: '/',
			} as never,
			files: {
				...snapshotFiles(
					manifest('@acme/root', undefined),
					"export { default } from 'kody:@acme/wrapper'",
				),
				'unbundled.ts': "export { default } from 'kody:@acme/wrapper/report'",
			},
			stagedDependencyPins: new Map([
				['@acme/wrapper', { sourceId: 'wrapper', publishedCommit: 'w2' }],
				[
					'@acme/report-auth',
					{
						sourceId: 'report-auth',
						publishedCommit: reusedArtifact ? 'n2' : 'n1',
						transitive: true,
					},
				],
			]),
			rebuildExport,
			credentialImportGraphs: [
				[
					{
						importer: null,
						specifier: 'kody:@acme/wrapper',
						pin: { sourceId: 'wrapper', publishedCommit: 'w1' },
						embeddedImports: [],
					},
				],
				...(reusedArtifact ? [[reusedArtifact]] : []),
			],
		})
	await expect(verify()).resolves.toMatchObject({
		needs: [expect.objectContaining({ key: 'reportToken' })],
	})
	expect(rebuildExport).not.toHaveBeenCalled()
	mocks.artifactInvalidationCutoffs.set(
		'wrapper:w1',
		'2026-05-02T00:00:00.000Z',
	)
	rebuildExport.mockResolvedValueOnce([historicalEdge])
	await expect(verify()).resolves.toMatchObject({
		needs: [expect.objectContaining({ key: 'reportToken' })],
	})
	expect(rebuildExport).toHaveBeenCalledExactlyOnceWith({
		files: exact,
		packageId: 'package-wrapper',
		entryPoint: 'report.ts',
		exportName: './report',
	})
	mocks.artifacts.delete(key)
	for (const provenance of [{ embeddedImports: [] }, { embeddedPins: [] }]) {
		rebuildExport.mockResolvedValueOnce([
			{
				...historicalEdge,
				...provenance,
				pin: { sourceId: 'report-auth', publishedCommit: 'n2' },
			},
		])
		await expect(verify()).rejects.toThrow('Republish "@acme/report-auth"')
	}
	const reusedArtifact = { ...historicalEdge, embeddedImports: [] }
	rebuildExport.mockResolvedValueOnce([reusedArtifact])
	await expect(verify(reusedArtifact)).resolves.toMatchObject({
		needs: [expect.objectContaining({ key: 'reportToken' })],
	})
	rebuildExport.mockResolvedValueOnce([
		{
			...reusedArtifact,
			pin: { sourceId: 'report-auth', publishedCommit: 'n2' },
		},
	])
	await expect(verify(reusedArtifact)).rejects.toThrow(
		'Republish "@acme/report-auth"',
	)
	rebuildExport.mockResolvedValueOnce([
		{
			...reusedArtifact,
			pin: { sourceId: 'report-auth', publishedCommit: 'n2' },
		},
	])
	await expect(
		verify({ ...reusedArtifact, specifier: 'kody:@acme/report-auth/audit' }),
	).resolves.toMatchObject({
		needs: expect.arrayContaining([
			expect.objectContaining({ key: 'reportToken' }),
			expect.objectContaining({ key: 'newToken' }),
		]),
	})
	rebuildExport.mockResolvedValueOnce(null)
	await expect(verify()).rejects.toThrow('Republish "@acme/wrapper"')
	mocks.snapshots.set('wrapper:w1', snapshotFiles(wrapper))
	await expect(verify()).rejects.toThrow('Republish "@acme/wrapper"')
})

test('staged credential verification follows rebuilt edges or exact historical artifact pins', async () => {
	consoleWarn.mockImplementation(() => {})
	mocks.supplierFlag.mockResolvedValue(true)
	const wrapper = manifest('@acme/wrapper', {
		calendar: {
			kind: 'secret',
			description: 'Calendar.',
			supplier: 'publisher',
		},
	})
	const nested = (extra: boolean) =>
		manifest('@acme/nested', {
			calendar: {
				kind: 'secret',
				description: 'Calendar.',
				supplier: 'executor',
			},
			...(extra
				? { newKey: { kind: 'secret' as const, description: 'New.' } }
				: {}),
		})
	function files(
		packageManifest: AuthoredPackageJson,
		entry = 'export default 1',
	) {
		return {
			'package.json': JSON.stringify(packageManifest),
			'index.ts': entry,
		}
	}
	addPackage({
		name: '@acme/wrapper',
		sourceId: 'wrapper',
		commit: 'w1',
		files: files(wrapper, "export { default } from 'kody:@formerly/nested'"),
		storedNeeds: [
			{
				key: 'calendar',
				kind: 'secret',
				provider: 'calendar',
				description: 'Old closure.',
				multiple: false,
				supplier: 'publisher',
			},
		],
	})
	addPackage({
		name: '@acme/nested',
		sourceId: 'nested',
		commit: 'n2',
		files: files(nested(true)),
	})
	mocks.snapshots.set('nested:n1', files(nested(false)))
	mocks.redirects.set('@formerly/nested', '@acme/nested')
	const root = {
		env,
		source: {
			id: 'root',
			user_id: 'org-1',
			entity_kind: 'package',
			manifest_path: 'package.json',
			source_root: '/',
		} as never,
		files: files(
			manifest('@acme/root', undefined),
			"export { default } from 'kody:@acme/wrapper'",
		),
		stagedDependencyPins: new Map(),
	}
	const wrapperEdge = {
		importer: null,
		specifier: 'kody:@acme/wrapper',
		pin: {
			sourceId: 'wrapper',
			publishedCommit: 'w1',
			packageName: '@acme/wrapper',
		},
	}
	const live = await preparePinnedStagedCredentialNeeds({
		...root,
		credentialImportGraphs: [
			[
				wrapperEdge,
				{
					importer: wrapperEdge.specifier,
					specifier: 'kody:@formerly/nested',
					pin: {
						sourceId: 'nested',
						publishedCommit: 'n2',
						packageName: '@acme/nested',
					},
				},
			],
		],
	})
	expect(live.needs).toEqual([
		expect.objectContaining({
			key: 'calendar',
			supplier: 'publisher',
			from: '@acme/wrapper',
		}),
		expect.objectContaining({ key: 'newKey', from: '@formerly/nested' }),
	])
	mocks.redirects.delete('@formerly/nested')
	const historical = await preparePinnedStagedCredentialNeeds({
		...root,
		credentialImportGraphs: [
			[
				{
					...wrapperEdge,
					embeddedImports: [
						{
							importer: null,
							specifier: 'kody:@formerly/nested',
							pin: {
								sourceId: 'nested',
								publishedCommit: 'n1',
								packageName: '@acme/nested',
							},
						},
					],
				},
			],
		],
	})
	expect(historical.needs).toEqual([
		expect.objectContaining({
			key: 'calendar',
			supplier: 'publisher',
			from: '@acme/wrapper',
		}),
	])
	expect(historical.digest).not.toBe(live.digest)
	mocks.redirects.set('@formerly/nested', '@acme/wrapper')
	await expect(
		preparePinnedStagedCredentialNeeds({
			...root,
			credentialImportGraphs: [
				[
					wrapperEdge,
					{
						importer: wrapperEdge.specifier,
						specifier: 'kody:@formerly/nested',
						pin: {
							sourceId: 'nested',
							publishedCommit: 'n2',
							packageName: '@acme/nested',
						},
					},
				],
			],
		}),
	).rejects.toThrow('Republish "@formerly/nested"')
	mocks.redirects.set('@formerly/nested', '@acme/nested')
	await expect(
		preparePinnedStagedCredentialNeeds({
			...root,
			credentialImportGraphs: [
				[
					{
						...wrapperEdge,
						embeddedImports: [
							{
								importer: null,
								specifier: 'kody:@formerly/nested',
								pin: {
									sourceId: 'missing-historical-source',
									publishedCommit: 'n1',
									packageName: '@acme/nested',
								},
							},
						],
					},
				],
			],
		}),
	).rejects.toThrow('Republish "@formerly/nested"')
	await expect(
		preparePinnedStagedCredentialNeeds({
			...root,
			credentialImportGraphs: [
				[
					{
						...wrapperEdge,
						embeddedPins: [
							{
								sourceId: 'nested',
								publishedCommit: 'n2',
								packageName: '@acme/nested',
							},
						],
					},
				],
			],
		}),
	).rejects.toThrow('Republish "@acme/wrapper"')
	expect(consoleWarn).toHaveBeenCalledWith(
		'package-import-redirect',
		expect.objectContaining({ deprecation: expect.any(String) }),
	)
})

test.each([
	['older revision', 'a1', 'kody:@acme/ancestor'],
	['different export', 'a2', 'kody:@acme/ancestor/report'],
])(
	'staged credential verification walks an embedded ancestor at a %s',
	async (_, commit, specifier) => {
		const ancestor = {
			...manifest('@acme/ancestor', undefined),
			exports: { '.': './index.ts', './report': './report.ts' },
		}
		const bridge = manifest('@acme/bridge', undefined)
		const leaf = manifest('@acme/leaf', {
			historical: { kind: 'secret', description: 'Historical credential.' },
		})
		function files(value: AuthoredPackageJson, entry: string) {
			return { 'package.json': JSON.stringify(value), 'index.ts': entry }
		}
		const leafImport = "export { default } from 'kody:@acme/leaf'"
		addPackage({
			name: ancestor.name,
			sourceId: 'ancestor',
			commit: 'a2',
			files: {
				...files(ancestor, "export { default } from 'kody:@acme/bridge'"),
				'report.ts': leafImport,
			},
		})
		mocks.snapshots.set('ancestor:a1', files(ancestor, leafImport))
		addPackage({
			name: bridge.name,
			sourceId: 'bridge',
			commit: 'b1',
			files: files(bridge, `export { default } from '${specifier}'`),
		})
		addPackage({
			name: leaf.name,
			sourceId: 'leaf',
			commit: 'l1',
			files: files(leaf, 'export default 1'),
		})
		const result = await preparePinnedStagedCredentialNeeds({
			env,
			source: {
				id: 'root',
				user_id: 'org-1',
				entity_kind: 'package',
				manifest_path: 'package.json',
				source_root: '/',
			} as never,
			files: files(
				manifest('@acme/root', undefined),
				"export { default } from 'kody:@acme/ancestor'",
			),
			stagedDependencyPins: new Map(),
			credentialImportGraphs: [
				[
					{
						importer: null,
						specifier: 'kody:@acme/ancestor',
						pin: { sourceId: 'ancestor', publishedCommit: 'a2' },
						embeddedImports: [
							{
								importer: null,
								specifier: 'kody:@acme/bridge',
								pin: { sourceId: 'bridge', publishedCommit: 'b1' },
								embeddedImports: [
									{
										importer: null,
										specifier,
										pin: { sourceId: 'ancestor', publishedCommit: commit },
										embeddedImports: [
											{
												importer: null,
												specifier: 'kody:@acme/leaf',
												pin: { sourceId: 'leaf', publishedCommit: 'l1' },
											},
										],
									},
								],
							},
						],
					},
				],
			],
		})
		expect(result.needs).toEqual([
			expect.objectContaining({ key: 'historical', from: '@acme/leaf' }),
		])
	},
)

test('credential verification walks separate embedded graphs at the same revision and export', async () => {
	const specifier = (name: string) => `kody:@acme/${name}`
	const edge = (
		name: string,
		importer: string | null,
		embeddedImports?: Array<StagedCredentialImport>,
	): StagedCredentialImport => ({
		importer: importer ? specifier(importer) : null,
		specifier: specifier(name),
		pin: { sourceId: name, publishedCommit: 'one' },
		embeddedImports,
	})
	for (const [name, child] of [
		['a', 'b'],
		['b', 'a'],
		['leaf', ''],
	] as const) {
		const declared = manifest(
			`@acme/${name}`,
			name === 'leaf'
				? {
						historical: {
							kind: 'secret',
							description: 'Historical credential.',
						},
					}
				: undefined,
		)
		addPackage({
			name: declared.name,
			sourceId: name,
			commit: 'one',
			files: snapshotFiles(
				declared,
				child ? `export { default } from '${specifier(child)}'` : undefined,
			),
		})
	}
	mocks.snapshots.set(
		'b:old',
		snapshotFiles(
			manifest('@acme/b', undefined),
			`export { default } from '${specifier('leaf')}'`,
		),
	)
	const oldB = {
		...edge('b', null, [edge('leaf', null)]),
		pin: { sourceId: 'b', publishedCommit: 'old' },
	}
	await expect(
		preparePinnedStagedCredentialNeeds({
			env,
			source: {
				id: 'root',
				user_id: 'org-1',
				manifest_path: 'package.json',
				source_root: '/',
			} as never,
			files: snapshotFiles(
				manifest('@acme/root', undefined),
				`export { default } from '${specifier('a')}'`,
			),
			stagedDependencyPins: new Map(),
			credentialImportGraphs: [
				[edge('a', null), edge('b', 'a', [edge('a', null, [oldB])])],
			],
		}),
	).resolves.toMatchObject({
		needs: [expect.objectContaining({ key: 'historical' })],
	})
})

test('credential verification reuses complete diamond subgraphs but not cyclic results', async () => {
	const specifier = (name: string) => `kody:@acme/${name}`
	const edge = (
		name: string,
		importer: string | null,
	): StagedCredentialImport => ({
		importer: importer ? specifier(importer) : null,
		specifier: specifier(name),
		pin: { sourceId: name, publishedCommit: 'one' },
	})
	for (const [name, children] of Object.entries({
		left: ['shared', 'a'],
		right: ['shared', 'b'],
		shared: [],
		a: ['b'],
		b: ['a'],
	})) {
		const declared = manifest(
			`@acme/${name}`,
			name === 'shared'
				? { shared: { kind: 'secret', description: 'Shared credential.' } }
				: undefined,
		)
		addPackage({
			name: declared.name,
			sourceId: name,
			commit: 'one',
			files: snapshotFiles(
				declared,
				children.map((child) => `import '${specifier(child)}';`).join('\n'),
			),
		})
	}
	await expect(
		preparePinnedStagedCredentialNeeds({
			env,
			source: {
				id: 'root',
				user_id: 'org-1',
				manifest_path: 'package.json',
				source_root: '/',
			} as never,
			files: snapshotFiles(
				manifest('@acme/root', undefined),
				`import '${specifier('left')}'; import '${specifier('right')}';`,
			),
			stagedDependencyPins: new Map(),
			credentialImportGraphs: [
				[
					edge('left', null),
					edge('right', null),
					edge('shared', 'left'),
					edge('shared', 'right'),
					edge('a', 'left'),
					edge('b', 'right'),
					edge('b', 'a'),
					edge('a', 'b'),
				],
			],
		}),
	).resolves.toMatchObject({
		needs: [expect.objectContaining({ key: 'shared' })],
	})
	const scanned = mocks.reachability.mock.calls.map(
		([{ rootPackage }]) => rootPackage.manifest.name,
	)
	expect(scanned.filter((name) => name === '@acme/shared')).toHaveLength(1)
	expect(scanned.filter((name) => name === '@acme/a')).toHaveLength(2)
	expect(scanned.filter((name) => name === '@acme/b')).toHaveLength(2)
})

test('a dependency lookup failure throws instead of yielding a partial closure', async () => {
	addPackage({
		name: '@acme/connector',
		sourceId: 'src-connector',
		commit: 'c1',
		credentials: { github: { kind: 'oauth', description: 'Repos.' } },
	})
	mocks.manifests.delete('src-connector')
	await expect(
		computeCredentialNeedsForPublishOrBackfill({
			env,
			userId: 'org-1',
			manifest: manifest('@acme/app', undefined),
			files: { 'index.ts': "import c from 'kody:@acme/connector'" },
		}),
	).rejects.toThrow()
	await expect(
		storePublishedCredentialNeeds({
			env,
			source: {
				id: 'src-app',
				user_id: 'org-1',
				entity_kind: 'package',
				manifest_path: 'package.json',
				source_root: '/',
			} as never,
			publishedCommit: 'c3',
			files: {
				'package.json': JSON.stringify({
					name: '@acme/app',
					exports: { '.': './index.ts' },
					kody: { description: 'App.' },
				}),
				'index.ts': "import c from 'kody:@acme/connector'",
			},
		}),
	).rejects.toThrow(
		'Could not store published credential needs. Retry the publish.',
	)
	expect(mocks.kv.has('src-app:c3')).toBe(false)
})
