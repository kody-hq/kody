import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import * as warnings from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import * as mounts from '#worker/package-runtime/secret-mount-compat.ts'
import { readPublishedCredentialStamp } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { createSnapshotFilesWorkspace } from './checks.ts'
import {
	bindPublishHeavyWork,
	createIsolatedPublishWorkRunner,
	createPublishSnapshotCheckWorkspace,
	createPublishWorkTree,
	loadStagedPublishWorkFiles,
	runStagedPublishWorkStep,
	stagePublishWorkFiles,
	type PublishWorkRequest,
} from './publish-work.ts'
import type { EntitySourceRow } from './types.ts'

const userId = ownerIdFromStored('user-1')

function createFakeKv() {
	const store = new Map<string, unknown>()
	const cancel = vi.fn()
	const kv = {
		store,
		cancel,
		get: vi.fn(async (key: string, type?: string) => {
			const value = store.get(key)
			if (value === undefined) return null
			if (type === 'json') return JSON.parse(value as string)
			if (type === 'stream') return new ReadableStream({ cancel })
			return value
		}),
		put: vi.fn(async (key: string, value: unknown) => {
			store.set(key, value)
		}),
		delete: vi.fn(async (key: string) => {
			store.delete(key)
		}),
	}
	return kv
}

const source = {
	id: 'source-1',
	user_id: 'user-1',
	entity_kind: 'package',
	entity_id: 'package-1',
	repo_id: 'repo-1',
	published_commit: 'commit-1',
	manifest_path: 'package.json',
	source_root: '/',
} as unknown as EntitySourceRow

test('publish work staging round-trips a tree larger than one KV value, binary bytes included', async () => {
	const kv = createFakeKv()
	const png = String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x00, 0xff)
	const files = {
		'package.json': '{"name":"@user/demo"}',
		// Past one staging batch, so staging must split a single file.
		'src/big.ts': `export const big = '${'é'.repeat(11 * 1024 * 1024)}'\n`,
		'assets/logo.png': png,
		'empty.txt': '',
		'utf16.txt': `${'x'.repeat(64 * 1024 - 1)}😀\ud800`,
	}
	const stagingKey = await stagePublishWorkFiles({
		kv: kv as unknown as KVNamespace,
		userId,
		tree: { files, kodyIgnoredDeclarationFiles: [] },
	})
	expect(stagingKey.startsWith('repo-checks-staging:v1:user-1:')).toBe(true)
	const chunkPuts = kv.put.mock.calls.filter(([key]) =>
		String(key).includes(':chunk:'),
	)
	expect(chunkPuts.length).toBeGreaterThan(1)
	for (const [, value] of chunkPuts) {
		expect(Buffer.byteLength(String(value))).toBeLessThanOrEqual(
			4 * 1024 * 1024,
		)
	}
	await expect(
		loadStagedPublishWorkFiles({
			kv: kv as unknown as KVNamespace,
			stagingKey,
		}),
	).resolves.toEqual({ files, kodyIgnoredDeclarationFiles: [] })
	kv.store.delete(`${stagingKey}:chunk:1`)
	await expect(
		loadStagedPublishWorkFiles({
			kv: kv as unknown as KVNamespace,
			stagingKey,
		}),
	).resolves.toBeNull()
})

test('a static package decodes one batch per manifest operation and still seals an empty stamp', async () => {
	const kv = createFakeKv()
	const env = { BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
	const manifest = JSON.stringify({
		name: '@user/demo',
		kody: {
			id: 'demo',
			description: 'Static demo',
			app: { entry: 'src/index.ts' },
		},
	})
	// Latin-1 bytes and escaped controls strain JSON staging even for a small app.
	const tile = ('é'.repeat(35) + '\0').repeat(620)
	const files: Record<string, string> = {}
	for (let i = 0; i < 640; i++) {
		if (i === 320) files['package.json'] = manifest
		files['assets/tile-' + i + '.png'] = tile
	}
	files['src/index.ts'] =
		'export default { fetch() { return new Response("ok") } }'
	const stagingKey = await stagePublishWorkFiles({
		kv: env.BUNDLE_ARTIFACTS_KV,
		userId,
		tree: { files, kodyIgnoredDeclarationFiles: [] },
	})
	const batches = kv.store.size - 1
	expect(batches).toBe(8)
	const steps: Array<string> = []
	const run = (request: PublishWorkRequest) =>
		runStagedPublishWorkStep({
			env,
			request,
			onStep: async (step) => {
				steps.push(step)
			},
		})
	const common = { userId, stagingKey }
	using compat = vi
		.spyOn(mounts, 'loadSecretMountCompatNotice')
		.mockResolvedValue('compat')
	using warning = vi
		.spyOn(warnings, 'loadCredentialAllowedPackagesPublishWarningNotice')
		.mockResolvedValue('warning')
	await expect(
		run({
			...common,
			op: 'notices',
			input: { source, nextCommit: 'head', baseUrl: 'https://kody.test' },
		}),
	).resolves.toMatchObject({
		secretMountCompat: 'compat',
		allowedPackagesPublishNotice: 'warning',
		allowedPackagesPublishNoticeEvaluated: true,
	})
	await expect(
		run({
			...common,
			op: 'store-credential-stamp',
			input: { source, publishedCommit: 'head' },
		}),
	).resolves.toEqual({ stamped: true })
	const reads = kv.get.mock.calls.filter(([key]) => key.includes(':chunk:'))
	expect(reads).toHaveLength(2 * batches)
	expect(reads.filter(([, type]) => type === 'json')).toHaveLength(2)
	expect(kv.cancel).toHaveBeenCalledTimes(2 * (batches - 1))
	expect(steps).toEqual(['staging', 'notices', 'staging', 'credentials'])
	expect(compat.mock.calls[0]![0].nextFiles).toEqual({
		'package.json': manifest,
	})
	expect(warning.mock.calls[0]![0].files).toEqual({ 'package.json': manifest })
	await expect(
		readPublishedCredentialStamp({
			env,
			sourceId: source.id,
			publishedCommit: 'head',
		}),
	).resolves.toMatchObject({ keys: [], depStamps: [] })
})

test('a staged manifest locator never substitutes a different entry or hides source from other steps', async () => {
	const kv = createFakeKv()
	const env = { BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
	const files = {
		'package.json': '{"name":"@user/demo"}',
		'assets/image.png': '\0'.repeat(740_000),
	}
	const tree = { files, kodyIgnoredDeclarationFiles: ['types.d.ts'] }
	const stagingKey = await stagePublishWorkFiles({
		kv: env.BUNDLE_ARTIFACTS_KV,
		userId,
		tree,
	})
	const stamp = (owner = userId) =>
		runStagedPublishWorkStep({
			env,
			request: {
				op: 'store-credential-stamp',
				userId: owner,
				stagingKey,
				input: { source, publishedCommit: 'head' },
			},
		})
	await expect(stamp(ownerIdFromStored('other'))).rejects.toThrow(
		'does not belong',
	)
	expect(kv.get).not.toHaveBeenCalled()
	const full = (onlyManifestPath?: string) =>
		loadStagedPublishWorkFiles({
			kv: env.BUNDLE_ARTIFACTS_KV,
			stagingKey,
			...(onlyManifestPath ? { onlyManifestPath } : {}),
		})
	await expect(full()).resolves.toEqual(tree)
	await expect(full('other/package.json')).resolves.toEqual(tree)
	const locator = JSON.parse(String(kv.store.get(stagingKey)))
	expect(locator.packageJson).toMatchObject({ path: 'package.json', chunk: 0 })
	// Legacy stagers wrote only chunk counts and ignored declarations.
	const { packageJson, ...legacy } = locator
	kv.store.set(stagingKey, JSON.stringify(legacy))
	await expect(full('package.json')).resolves.toEqual(tree)
	expect(kv.cancel).not.toHaveBeenCalled()
	kv.store.set(stagingKey, JSON.stringify({ ...legacy, packageJson }))
	const first = stagingKey + ':chunk:0'
	kv.store.set(
		first,
		String(kv.store.get(first)).replace('@user/demo', '@user/changed'),
	)
	await expect(stamp()).rejects.toThrow('staging data expired or is missing')
	await expect(
		readPublishedCredentialStamp({
			env,
			sourceId: source.id,
			publishedCommit: 'head',
		}),
	).resolves.toBeNull()
})

test.each(['split', 'ambiguous'])(
	'a %s manifest keeps the full staged tree',
	async (scenario) => {
		const kv = createFakeKv() as unknown as KVNamespace
		const files: Record<string, string> = {
			'package.json':
				scenario === 'split' ? ' '.repeat(64 * 1024) + '{}' : '{}',
			'asset.bin': '\0'.repeat(740_000),
		}
		if (scenario === 'ambiguous')
			files['app/package.json'] = '{"name":"nested"}'
		const tree = {
			files,
			kodyIgnoredDeclarationFiles: [],
		}
		const stagingKey = await stagePublishWorkFiles({ kv, userId, tree })
		await expect(
			loadStagedPublishWorkFiles({
				kv,
				stagingKey,
				onlyManifestPath: 'package.json',
			}),
		).resolves.toEqual(tree)
	},
)

test('a missing publish staging manifest returns null and leaves nothing to discard', async () => {
	const kv = createFakeKv()
	const stagingKey = 'repo-checks-staging:v1:user-1:expired'
	await expect(
		loadStagedPublishWorkFiles({
			kv: kv as unknown as KVNamespace,
			stagingKey,
		}),
	).resolves.toBeNull()
	expect(kv.get.mock.calls).toEqual([[stagingKey, 'json']])

	const fake = createFakeNamespace(async () => null)
	const runner = createIsolatedPublishWorkRunner({
		REPO_SESSION: fake.namespace,
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)!
	await runner.discard(stagingKey)
	expect(kv.delete).not.toHaveBeenCalled()
})

test('the snapshot check workspace passes binary blobs by size only, except .wasm modules keep their bytes', async () => {
	const wasmBytes = String.fromCharCode(
		0x00,
		0x61,
		0x73,
		0x6d,
		0x01,
		0x00,
		0x00,
		0x00,
	)
	const workspace = createPublishSnapshotCheckWorkspace({
		'package.json': '{"name":"@user/demo"}',
		'assets/logo.png': String.fromCharCode(0x89, 0x50, 0x00, 0xff),
		'src/og/wasm/yoga.wasm': wasmBytes,
	})
	await expect(workspace.readFile('package.json')).resolves.toBe(
		'{"name":"@user/demo"}',
	)
	await expect(workspace.readFile('assets/logo.png')).resolves.toBe('')
	await expect(workspace.stat('assets/logo.png')).resolves.toEqual({
		size: 4,
	})
	await expect(workspace.readFile('src/og/wasm/yoga.wasm')).resolves.toBe(
		wasmBytes,
	)
	await expect(workspace.stat('src/og/wasm/yoga.wasm')).resolves.toEqual({
		size: 8,
	})
	expect((await workspace.glob()).map((entry) => entry.path).sort()).toEqual([
		'assets/logo.png',
		'package.json',
		'src/og/wasm/yoga.wasm',
	])
})

test.each([
	['publish snapshot', createPublishSnapshotCheckWorkspace],
	['in-memory snapshot', createSnapshotFilesWorkspace],
] as const)(
	'%s glob scopes nested roots and preserves root-level walks',
	async (_, createWorkspace) => {
		const files = {
			'package.json': '{}',
			'packages/demo/package.json': '{}',
			'packages/demo/.kodyignore': '',
			'packages/demo/src/index.ts': 'export {}',
			'packages/demo-other/index.ts': 'export {}',
		}
		const workspace = createWorkspace(files)

		expect(
			(await workspace.glob('packages/demo/**/*')).map(({ path }) => path),
		).toEqual([
			'packages/demo/package.json',
			'packages/demo/.kodyignore',
			'packages/demo/src/index.ts',
		])
		expect((await workspace.glob('**/*')).map(({ path }) => path)).toEqual(
			Object.keys(files),
		)
	},
)

function createFakeNamespace(
	handler: (input: {
		name: string
		request: PublishWorkRequest
	}) => Promise<unknown>,
	lastStep: string | null = null,
) {
	const names: Array<string> = []
	return {
		names,
		namespace: {
			idFromName: (name: string) => ({ name }),
			get: (id: { name: string }) => {
				names.push(id.name)
				return {
					runIsolatedPublishWork: async (request: PublishWorkRequest) =>
						await handler({ name: id.name, request }),
					takeLastCheckStep: async () => lastStep,
				}
			},
		},
	}
}

test.each(['app', 'library', 'scan-error'] as const)(
	'isolates the app profile scan from grant reconciliation: %s',
	async (scenario) => {
		const requests: Array<{ name: string; request: PublishWorkRequest }> = []
		const scan = {
			status: 'uncertain',
			reasons: ['The app picks capability names at run time.'],
		} as const
		const scanError = new Error('Profile scan failed')
		const fake = createFakeNamespace(async (call) => {
			requests.push(call)
			if (call.request.op === 'package-app-profile-scan') {
				if (scenario === 'scan-error') throw scanError
				return scenario === 'library' ? null : scan
			}
			return {
				status: 'needs-approval',
				profileId: 'profile-1',
				reasons: scan.reasons,
			}
		})
		const runner = createIsolatedPublishWorkRunner({
			REPO_SESSION: fake.namespace,
			BUNDLE_ARTIFACTS_KV: createFakeKv(),
		} as unknown as Env)!
		const stagingKey = await runner.stage({
			userId,
			tree: { files: {}, kodyIgnoredDeclarationFiles: [] },
		})
		const work = bindPublishHeavyWork({ runner, stagingKey, userId })
		const profile = {
			source,
			publishedCommit: 'commit-2',
			publisherId: 'person-1',
			baseUrl: 'https://example.test',
		}
		const result = work.reconcilePackageAppProfile(profile)
		if (scenario === 'scan-error') {
			await expect(result).rejects.toBe(scanError)
		} else if (scenario === 'library') {
			await expect(result).resolves.toEqual({ status: 'skipped' })
		} else {
			await expect(result).resolves.toEqual({
				status: 'needs-approval',
				profileId: 'profile-1',
				reasons: scan.reasons,
			})
		}
		expect(requests.map(({ request }) => request)).toEqual([
			{ op: 'package-app-profile-scan', stagingKey, userId, input: profile },
			...(scenario === 'app'
				? [
						{
							op: 'package-app-profile-grants',
							stagingKey,
							userId,
							input: { ...profile, scan },
						},
					]
				: []),
		])
		expect(new Set(requests.map(({ name }) => name)).size).toBe(requests.length)
	},
)

test('every publish work step runs on its own fresh throwaway isolate', async () => {
	const kv = createFakeKv()
	const fake = createFakeNamespace(async ({ request }) =>
		request.op === 'store-credential-stamp' ? { stamped: true } : null,
	)
	const runner = createIsolatedPublishWorkRunner({
		REPO_SESSION: fake.namespace,
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)
	expect(runner?.isolated).toBe(true)
	const stagingKey = await runner!.stage({
		userId,
		tree: createPublishWorkTree({
			files: { 'package.json': '{}' },
			sourceRoot: '/',
		}),
	})
	await runner!.run({
		op: 'store-credential-needs',
		stagingKey,
		userId,
		input: { source, publishedCommit: 'commit-2' },
	})
	await expect(
		runner!.run({
			op: 'store-credential-stamp',
			stagingKey,
			userId,
			input: { source, publishedCommit: 'commit-2' },
		}),
	).resolves.toEqual({ stamped: true })
	expect(fake.names).toHaveLength(2)
	expect(new Set(fake.names).size).toBe(2)
	expect(fake.names[0]).toMatch(
		/^isolated-publish-store-credential-needs-user-1-/,
	)
	await runner!.discard(stagingKey)
	expect([...kv.store.keys()]).toEqual([])
	expect(
		createIsolatedPublishWorkRunner({ APP_DB: {} } as unknown as Env),
	).toBeNull()
})

test('a credential needs scan names large ignorable files, not the runtime graph', async () => {
	const fake = createFakeNamespace(async () => {
		throw new Error(
			"Durable Object's isolate exceeded its memory limit and was reset.",
		)
	}, 'package-checks')
	const runner = createIsolatedPublishWorkRunner({
		REPO_SESSION: fake.namespace,
		BUNDLE_ARTIFACTS_KV: createFakeKv(),
	} as unknown as Env)!
	const stagingKey = await runner.stage({
		userId,
		tree: createPublishWorkTree({
			files: {
				'package.json': JSON.stringify({
					name: '@example/demo',
					exports: { '.': './src/index.ts' },
				}),
				'src/index.ts': 'export default async () => null',
				'scripts/generate.ts': 'x'.repeat(40 * 1024),
				'tsconfig.json': '{}',
			},
			sourceRoot: '/',
		}),
	})
	const error = await runner
		.run({
			op: 'store-credential-needs',
			stagingKey,
			userId,
			input: { source, publishedCommit: 'commit-2' },
		})
		.catch((caught: unknown) => caught as Error)
	expect((error as Error).message).toContain('exceeded a Kody compute limit')
	expect((error as Error).message).toContain('the package checks')
	expect((error as Error).message).toContain('`scripts/generate.ts`')
	expect((error as Error).message).toContain('`.kodyignore`')
	// The credential scan reads source text and never bundles, so the
	// runtime import graph is not what it ran out on.
	expect((error as Error).message).not.toContain('Runtime code reachable')
	expect((error as Error).message).not.toContain('tsconfig.json')
})

test.each([
	['notices', 'preparing publish notices'],
	['credentials', 'preparing publish notices'], // previous isolate version
	['staging', 'staging the package files'],
	[null, 'could not confirm the publish step'],
] as const)(
	'a notices reset with marker %s does not blame the stamp or reload source',
	async (lastStep, label) => {
		const kv = createFakeKv()
		const reset = new Error(
			'Durable Object exceeded its CPU time limit and was reset.',
		)
		const fake = createFakeNamespace(async () => {
			throw reset
		}, lastStep)
		const runner = createIsolatedPublishWorkRunner({
			REPO_SESSION: fake.namespace,
			BUNDLE_ARTIFACTS_KV: kv,
		} as unknown as Env)!
		const failure = await runner
			.run({
				op: 'notices',
				stagingKey: 'repo-checks-staging:v1:user-1:key',
				userId,
				input: { source, nextCommit: 'commit-2', baseUrl: 'https://kody.test' },
			})
			.catch((error: unknown) => error as Error)
		expect(failure).toBeInstanceOf(Error)
		expect((failure as Error).cause).toBe(reset)
		expect((failure as Error).message).toContain(label)
		expect((failure as Error).message).not.toMatch(/credential stamp|dev check/)
		expect(kv.get).not.toHaveBeenCalled()
	},
)

test('a step that still hits the CPU limit on its own fails with a compute-limit message naming the step', async () => {
	const cpuReset = new Error(
		'Durable Object exceeded its CPU time limit and was reset.',
	)
	const fake = createFakeNamespace(async () => {
		throw cpuReset
	}, 'credentials')
	const runner = createIsolatedPublishWorkRunner({
		REPO_SESSION: fake.namespace,
		BUNDLE_ARTIFACTS_KV: createFakeKv(),
	} as unknown as Env)!
	const error = await runner
		.run({
			op: 'store-credential-stamp',
			stagingKey: 'repo-checks-staging:v1:user-1:key',
			userId,
			input: { source, publishedCommit: 'commit-2' },
		})
		.catch((caught: unknown) => caught as Error)
	expect(error).toBeInstanceOf(Error)
	expect((error as Error).message).toContain('exceeded a Kody compute limit')
	expect((error as Error).message).toContain(
		'storing the declared credential stamp',
	)
	expect((error as Error).cause).toBe(cpuReset)
	expect((error as Error).message).not.toContain('dev check')

	// Checks report the limit as a failed check, like packageCheck.
	await expect(
		runner.run({
			op: 'checks',
			stagingKey: 'repo-checks-staging:v1:user-1:key',
			userId,
			input: {
				mode: 'authoring',
				manifestPath: 'package.json',
				sourceRoot: '/',
				baseUrl: 'https://kody.test',
			},
		}),
	).resolves.toMatchObject({
		ok: false,
		manifest: null,
		results: [
			expect.objectContaining({
				kind: 'credentials',
				ok: false,
				message: expect.stringContaining(
					'ran out of CPU time in the check runner',
				),
			}),
		],
	})

	// Deploy resets keep propagating so idempotent callers retry.
	const deployReset = new Error(
		'Durable Object reset because its code was updated.',
	)
	const deployFake = createFakeNamespace(async () => {
		throw deployReset
	})
	await expect(
		createIsolatedPublishWorkRunner({
			REPO_SESSION: deployFake.namespace,
			BUNDLE_ARTIFACTS_KV: createFakeKv(),
		} as unknown as Env)!.run({
			op: 'notices',
			stagingKey: 'repo-checks-staging:v1:user-1:key',
			userId,
			input: { source, nextCommit: 'commit-2', baseUrl: 'https://kody.test' },
		}),
	).rejects.toBe(deployReset)
})

function stagedBytes(kv: ReturnType<typeof createFakeKv>) {
	return [...kv.store.entries()]
		.filter(([key]) => key.includes(':chunk:'))
		.reduce((total, [, value]) => total + Buffer.byteLength(String(value)), 0)
}

test('.kodyignore drops ignored files before staging, so they never count toward staged bytes', async () => {
	const kept = {
		'package.json': '{"name":"@example/demo"}',
		'.kodyignore': 'fixtures/\n*.d.ts\n',
		'src/index.ts': 'export default async () => null\n',
	}
	const tree = createPublishWorkTree({
		files: {
			...kept,
			'fixtures/huge.json': 'x'.repeat(8 * 1024 * 1024),
			'types/generated.d.ts': 'export {}\n',
		},
		sourceRoot: '/',
	})
	expect(tree).toEqual({
		files: kept,
		kodyIgnoredDeclarationFiles: ['types/generated.d.ts'],
	})

	const kv = createFakeKv()
	const stagingKey = await stagePublishWorkFiles({
		kv: kv as unknown as KVNamespace,
		userId,
		tree,
	})
	expect(stagedBytes(kv)).toBeLessThan(1024)
	await expect(
		loadStagedPublishWorkFiles({
			kv: kv as unknown as KVNamespace,
			stagingKey,
		}),
	).resolves.toEqual(tree)
})

test('without .kodyignore matches the staged tree is the snapshot unchanged', async () => {
	const files = {
		'package.json': '{"name":"@example/demo"}',
		'src/index.ts': 'export default async () => null\n',
	}
	expect(createPublishWorkTree({ files, sourceRoot: '/' }).files).toBe(files)
	const outsideRoot = {
		'README.md': 'repo readme\n',
		'packages/app/package.json': '{"name":"@example/app"}',
		'packages/app/.kodyignore': 'README.md\n',
		'packages/app/README.md': 'ignored\n',
	}
	expect(
		createPublishWorkTree({ files: outsideRoot, sourceRoot: 'packages/app' })
			.files,
	).toEqual({
		'README.md': 'repo readme\n',
		'packages/app/package.json': '{"name":"@example/app"}',
		'packages/app/.kodyignore': 'README.md\n',
	})
})

test.each<{
	kind: string
	kody: Record<string, unknown>
	source: string
	docs: Record<string, string>
}>([
	{
		kind: 'docs',
		kody: {},
		source: 'export const ready = true',
		docs: {},
	},
	{
		kind: 'capabilities',
		kody: { app: { entry: 'src/index.ts' } },
		source:
			"import { kody } from 'kody:runtime'\nexport default { async fetch() { await kody.metaListCapabilities({}); return new Response('ok') } }",
		docs: { 'README.md': '# Package', 'AGENTS.md': '# Instructions' },
	},
])(
	'staged authoring checks enforce $kind unless the codemod opts out',
	async ({ kind, kody, source, docs }) => {
		const kv = createFakeKv()
		const env = { BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
		const stagingKey = await stagePublishWorkFiles({
			kv: env.BUNDLE_ARTIFACTS_KV,
			userId,
			tree: createPublishWorkTree({
				sourceRoot: '/',
				files: {
					...docs,
					'package.json': JSON.stringify({
						name: '@example/demo',
						kody: {
							id: 'demo',
							description: 'Test package for checks',
							...kody,
						},
					}),
					'src/index.ts': source,
				},
			}),
		})
		const run = (
			opts: Partial<Extract<PublishWorkRequest, { op: 'checks' }>['input']>,
		) =>
			runStagedPublishWorkStep({
				env,
				request: {
					op: 'checks',
					stagingKey,
					userId,
					input: {
						mode: 'authoring',
						manifestPath: 'package.json',
						sourceRoot: '/',
						baseUrl: 'https://kody.test',
						deferBundleCheckToRebuild: true,
						...opts,
					},
				},
			})
		await expect(run({})).resolves.toMatchObject({
			ok: false,
			results: expect.arrayContaining([
				expect.objectContaining({ kind, ok: false }),
			]),
		})
		await expect(
			run({
				requirePackageDocs: false,
				enforceAppCapabilities: false,
			}),
		).resolves.toMatchObject({
			results: expect.not.arrayContaining([
				expect.objectContaining({ kind, ok: false }),
			]),
		})
	},
)

test('a staged step records the staging step before it loads the tree', async () => {
	const steps: Array<string> = []
	await expect(
		runStagedPublishWorkStep({
			env: { BUNDLE_ARTIFACTS_KV: createFakeKv() } as unknown as Env,
			request: {
				op: 'checks',
				stagingKey: 'repo-checks-staging:v1:user-1:missing',
				userId,
				input: {
					mode: 'session',
					manifestPath: 'package.json',
					sourceRoot: '/',
					baseUrl: '/',
				},
			},
			onStep: async (step) => {
				steps.push(step)
			},
		}),
	).rejects.toThrow(/staging data expired or is missing/)
	expect(steps).toEqual(['staging'])
})

test('a checks reset reads the recorded step through a new stub, not the broken one', async () => {
	const kv = createFakeKv()
	const stubsById = new Map<string, number>()
	const namespace = {
		idFromName: (name: string) => ({ name }),
		get: (id: { name: string }) => {
			const seen = stubsById.get(id.name) ?? 0
			stubsById.set(id.name, seen + 1)
			const broken = seen === 0
			return {
				runIsolatedPublishWork: async () => {
					throw new Error(
						'Durable Object exceeded its CPU time limit and was reset.',
					)
				},
				// A reset stub stays broken; only a new stub reaches the restarted
				// instance and the step it recorded before the reset.
				takeLastCheckStep: async () => {
					if (broken) throw new Error('This stub is broken.')
					return 'credentials'
				},
			}
		},
	}
	const runner = createIsolatedPublishWorkRunner({
		REPO_SESSION: namespace,
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)
	const stagingKey = await runner!.stage({
		userId,
		tree: createPublishWorkTree({
			files: { 'package.json': '{}' },
			sourceRoot: '/',
		}),
	})
	const result = (await runner!.run({
		op: 'checks',
		stagingKey,
		userId,
		input: {
			mode: 'authoring',
			manifestPath: 'package.json',
			sourceRoot: '/',
			baseUrl: 'https://kody.test',
		},
	} as never)) as {
		ok: boolean
		results: Array<{ kind: string; message: string }>
	}
	expect(result.ok).toBe(false)
	expect(result.results[0]?.kind).toBe('credentials')
	expect(result.results[0]?.message).toContain('declared credential stamp')
	expect(result.results[0]?.message).not.toContain('staging the package files')
})

test('isolated publish work runner records coordinator steps for clone and work ops', async () => {
	const kv = createFakeKv()
	const recorded: Array<string> = []
	const namespace = {
		idFromName: (name: string) => ({ name }),
		get: () => ({
			runIsolatedExternalRefClone: async () => ({
				stagingKey: 'staged-key',
				headCommit: 'abc123',
				isFastForward: true,
				phaseTimings: {},
			}),
			runIsolatedPublishWork: async () => ({
				ok: true,
				results: [],
				manifest: null,
			}),
		}),
	}
	const runner = createIsolatedPublishWorkRunner(
		{
			REPO_SESSION: namespace,
			BUNDLE_ARTIFACTS_KV: kv,
		} as unknown as Env,
		false,
		async (step) => {
			recorded.push(step)
		},
	)
	await runner!.cloneExternalRef({
		userId,
		source: {} as never,
		commit: 'abc123',
		previousCommit: null,
	})
	await runner!.run({
		op: 'checks',
		stagingKey: 'staged-key',
		userId,
		input: {} as never,
	})
	await runner!.run({
		op: 'write-snapshot',
		stagingKey: 'staged-key',
		userId,
		input: {} as never,
	})
	expect(recorded).toEqual(['clone', 'package-checks', 'source-snapshot'])
})
