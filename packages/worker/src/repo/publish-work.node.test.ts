import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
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
	const kv = {
		store,
		get: vi.fn(async (key: string, type?: string) => {
			const value = store.get(key)
			if (value === undefined) return null
			if (type === 'json') return JSON.parse(value as string)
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

test('a credential-step compute-limit error names large ignorable files, not the runtime graph', async () => {
	const fake = createFakeNamespace(async () => {
		throw new Error(
			"Durable Object's isolate exceeded its memory limit and was reset.",
		)
	}, 'credentials')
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
			op: 'store-credential-stamp',
			stagingKey,
			userId,
			input: { source, publishedCommit: 'commit-2' },
		})
		.catch((caught: unknown) => caught as Error)
	expect((error as Error).message).toContain('exceeded a Kody compute limit')
	expect((error as Error).message).toContain('the credential stamp scan')
	expect((error as Error).message).toContain('`scripts/generate.ts`')
	expect((error as Error).message).toContain('`.kodyignore`')
	// The credential scan reads source text and never bundles, so the
	// runtime import graph is not what it ran out on.
	expect((error as Error).message).not.toContain('Runtime code reachable')
	expect((error as Error).message).not.toContain('tsconfig.json')
})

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
	expect((error as Error).message).toContain('the credential stamp scan')
	expect((error as Error).cause).toBe(cpuReset)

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
				message: expect.stringContaining('ran out of memory or CPU time'),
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
		kind: 'credentials',
		kody: { secretMounts: { token: { name: 'TOKEN' } } },
		source:
			"import { createAuthenticatedFetch } from 'kody:runtime'\nexport const run = (name: string) => createAuthenticatedFetch(name)",
		docs: { 'README.md': '# Package', 'AGENTS.md': '# Instructions' },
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
				enforceCredentialStamp: false,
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
	expect(result.results[0]?.message).toContain('credential stamp scan')
	expect(result.results[0]?.message).not.toContain('staging the package files')
})
