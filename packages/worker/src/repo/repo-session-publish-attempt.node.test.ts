import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type { Workspace } from '@cloudflare/shell'
import type git from 'isomorphic-git'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type * as CloudflareWorkers from 'cloudflare:workers'
import type * as Artifacts from './artifacts.ts'
import type * as Checks from './checks.ts'
import type * as EntitySources from './entity-sources.ts'
import type * as ExternalPublishClone from './external-publish-clone.ts'
import type * as RepoSessions from './repo-sessions.ts'
import type * as PublishedRuntimeArtifacts from '#worker/package-runtime/published-runtime-artifacts.ts'
import type * as PublishedBundleArtifactsModule from '#worker/package-runtime/published-bundle-artifacts.ts'
import type * as SavedPackageRepo from '#worker/package-registry/repo.ts'
import type * as CredentialNeedsApproval from '#worker/credentials/credential-needs-approval.ts'
import {
	recordPackageAppPublisher,
	recordPackageAppPublisherUnknown,
} from '#worker/package-runtime/package-app-authority.ts'
import type * as StorageBuckets from '#worker/storage-buckets/service.ts'
import {
	repoSessionMockModule as mockModule,
	publishedBundleArtifactsRepoSessionMocks,
	checkedPublishState,
	createDurableObjectState,
	createExternalClone,
	createEnv,
	setCommonSessionFixtures,
} from '#worker/test-support/repo-session-do.ts'

vi.mock('./transfer-branch-lag.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./transfer-branch-lag.ts')>()),
	hasUnreconciledTransfer: async () => false,
	hasTransferWriteBlock: async () => false,
}))

vi.mock('cloudflare:workers', async (importOriginal) => {
	const actual = await importOriginal<typeof CloudflareWorkers>()
	return {
		...actual,
		DurableObject: class {
			protected readonly ctx: DurableObjectState
			protected readonly env: Env

			constructor(ctx: DurableObjectState, env: Env) {
				this.ctx = ctx
				this.env = env
			}
		},
	}
})

vi.mock('@cloudflare/shell', () => ({
	Workspace: class {
		constructor(_options: unknown) {}
		exists(path: string) {
			return mockModule.workspaceExists(path)
		}
		stat(path: string) {
			return mockModule.workspaceStat(path)
		}
		readFile(path: string) {
			return mockModule.workspaceReadFile(path)
		}
		readFileBytes(path: string) {
			return mockModule.workspaceReadFileBytes(path)
		}
		writeFile(path: string, content: string) {
			return mockModule.workspaceWriteFile(path, content)
		}
		writeFileBytes(path: string, content: Uint8Array) {
			return mockModule.workspaceWriteFileBytes(path, content)
		}
		mkdir(...args: Parameters<Workspace['mkdir']>) {
			return mockModule.workspaceMkdir(...args)
		}
		rm(...args: Parameters<Workspace['rm']>) {
			return mockModule.workspaceRm(...args)
		}
		glob(pattern: string) {
			return mockModule.workspaceGlob(pattern)
		}
	},
	WorkspaceFileSystem: class {
		constructor(_workspace: unknown) {}
	},
	createWorkspaceStateBackend: vi.fn(() => ({
		planEdits: vi.fn(
			async (
				instructions: Array<{ kind: string; path: string; content?: string }>,
			) => ({
				edits: instructions.map((instruction) => ({
					instruction,
					path: instruction.path,
					changed: true,
					content: instruction.content ?? '',
					diff: '',
				})),
				totalChanged: instructions.length,
				totalInstructions: instructions.length,
			}),
		),
		applyEditPlan: vi.fn(
			async (plan: {
				edits: Array<{ path: string; content: string; diff: string }>
				totalChanged: number
			}) => ({
				dryRun: false,
				totalChanged: plan.totalChanged,
				edits: plan.edits.map((edit) => ({
					path: edit.path,
					changed: true,
					content: edit.content,
					diff: edit.diff,
				})),
			}),
		),
		walkTree: vi.fn(),
	})),
}))

vi.mock('@cloudflare/shell/git', () => ({
	createGit: vi.fn(() => mockModule.git),
}))

// Staging runs real isomorphic-git against the workspace; here the mocked
// status entries decide whether there is anything to commit.
vi.mock('./stage-workspace-changes.ts', () => ({
	stageWorkspaceChanges: async () =>
		mockModule.gitState.statusEntries.length > 0,
}))

vi.mock('./isomorphic-git-lazy.ts', () => ({
	loadIsomorphicGit: async () => ({
		git: {
			push: (...args: Parameters<typeof git.push>) =>
				mockModule.rawPush(...args),
			commit: (...args: Parameters<typeof git.commit>) =>
				mockModule.rawCommit(...args),
			readBlob: mockModule.readBlob,
			fetch: mockModule.rawFetch,
			merge: mockModule.rawMerge,
			checkout: mockModule.rawCheckout,
			resolveRef: (...args: Parameters<typeof git.resolveRef>) =>
				mockModule.rawResolveRef(...args),
			writeRef: (...args: Parameters<typeof git.writeRef>) =>
				mockModule.rawWriteRef(...args),
		},
		http: {},
		createGit: () => mockModule.git,
	}),
}))

vi.mock('./repo-sessions.ts', () => ({
	getRepoSessionById: (
		...args: Parameters<typeof RepoSessions.getRepoSessionById>
	) => mockModule.getRepoSessionById(...args),
	insertRepoSession: vi.fn(async () => undefined),
	updateRepoSession: (
		...args: Parameters<typeof RepoSessions.updateRepoSession>
	) => mockModule.updateRepoSession(...args),
	deleteRepoSession: vi.fn(async () => undefined),
}))

vi.mock('./entity-sources.ts', () => ({
	readEntitySourceById: async () => null,
	getEntitySourceById: (
		...args: Parameters<typeof EntitySources.getEntitySourceById>
	) => mockModule.getEntitySourceById(...args),
	claimEntitySourcePublishAttempt: (
		...args: Parameters<typeof EntitySources.claimEntitySourcePublishAttempt>
	) => mockModule.claimEntitySourcePublishAttempt(...args),
	moveEntitySourcePublishedCommit: (
		...args: Parameters<typeof EntitySources.moveEntitySourcePublishedCommit>
	) => mockModule.moveEntitySourcePublishedCommit(...args),
	revertEntitySourcePublishedCommitTo: (
		...args: Parameters<
			typeof EntitySources.revertEntitySourcePublishedCommitTo
		>
	) => mockModule.revertEntitySourcePublishedCommitTo(...args),
	updateEntitySource: (
		...args: Parameters<typeof EntitySources.updateEntitySource>
	) => mockModule.updateEntitySource(...args),
	markEntitySourcePendingExternalReconcile: (
		...args: Parameters<
			typeof EntitySources.markEntitySourcePendingExternalReconcile
		>
	) => mockModule.markEntitySourcePendingExternalReconcile(...args),
}))

vi.mock('./artifacts.ts', async () => {
	const actual = await vi.importActual<typeof Artifacts>('./artifacts.ts')
	return {
		...actual,
		resolveArtifactSourceRepo: (
			...args: Parameters<typeof Artifacts.resolveArtifactSourceRepo>
		) => mockModule.resolveArtifactSourceRepo(...args),
		resolveExistingArtifactSourceRepo: (
			...args: Parameters<typeof Artifacts.resolveExistingArtifactSourceRepo>
		) => mockModule.resolveExistingArtifactSourceRepo(...args),
		resolveArtifactDefaultBranchHead: (
			...args: Parameters<typeof Artifacts.resolveArtifactDefaultBranchHead>
		) => mockModule.resolveArtifactDefaultBranchHead(...args),
		resolveArtifactSourceHead: (
			...args: Parameters<typeof Artifacts.resolveArtifactSourceHead>
		) => mockModule.resolveArtifactSourceHead(...args),
		listArtifactServerRefs: (
			...args: Parameters<typeof Artifacts.listArtifactServerRefs>
		) => mockModule.listArtifactServerRefs(...args),
	}
})

vi.mock('./checks.ts', () => ({
	runRepoChecks: (...args: Parameters<typeof Checks.runRepoChecks>) =>
		mockModule.runRepoChecks(...args),
	validatePackageBundles: (
		...args: Parameters<typeof Checks.validatePackageBundles>
	) => mockModule.validatePackageBundles(...args),
	runPackageTypecheckLanguageService: (
		...args: Parameters<typeof Checks.runPackageTypecheckLanguageService>
	) => mockModule.runPackageTypecheckLanguageService(...args),
	formatFailedRepoCheckMessages: (
		results: Array<{ ok: boolean; message: string }>,
		fallback = 'Publish checks failed.',
	) => {
		const failed = results
			.filter((entry) => !entry.ok)
			.map((entry) => entry.message)
			.filter((message) => message.trim().length > 0)
		return failed.length > 0 ? failed.join('\n') : fallback
	},
	createSnapshotFilesWorkspace: (files: Record<string, string>) => ({
		async readFile(path: string) {
			return files[path.trim().replace(/^\/+/, '')] ?? null
		},
		async glob() {
			return Object.keys(files).map((path) => ({
				path,
				type: 'file' as const,
			}))
		},
	}),
}))

vi.mock('./external-publish-clone.ts', () => ({
	externalPublishWorkspaceDir: '/repo',
	isWorkspaceSqliteTooBigMessage: (message: string) =>
		message.includes('SQLITE_TOOBIG') ||
		/string or blob too big/i.test(message),
	buildWorkspaceSqliteTooBigCallerMessage: (operation: string) =>
		`${operation} failed because a git object exceeded the Durable Object SQLite 2 MiB row limit`,
	cloneExternalPublishWorkspace: (
		...args: Parameters<
			typeof ExternalPublishClone.cloneExternalPublishWorkspace
		>
	) => mockModule.cloneExternalPublishWorkspace(...args),
}))

const skillSnapshot = vi.hoisted(() => vi.fn())

vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', async () => {
	const actual = await vi.importActual<typeof PublishedRuntimeArtifacts>(
		'#worker/package-runtime/published-runtime-artifacts.ts',
	)
	return {
		...actual,
		readPublishedSourceSnapshot: skillSnapshot,
		writePublishedCredentialNeeds: async () => {},
		writePublishedCredentialStamp: vi.fn(async () => {}),
		writePublishedSourceSnapshot: (
			...args: Parameters<
				typeof PublishedRuntimeArtifacts.writePublishedSourceSnapshot
			>
		) => mockModule.writePublishedSourceSnapshot(...args),
		loadPublishedSourceSnapshot: (
			...args: Parameters<
				typeof PublishedRuntimeArtifacts.loadPublishedSourceSnapshot
			>
		) => mockModule.loadPublishedSourceSnapshot(...args),
		loadPublishedSourceManifestSnapshot: (
			...args: Parameters<
				typeof PublishedRuntimeArtifacts.loadPublishedSourceManifestSnapshot
			>
		) => mockModule.loadPublishedSourceManifestSnapshot(...args),
	}
})

vi.mock('#worker/package-runtime/published-bundle-artifacts.ts', async () => {
	const actual = await vi.importActual<typeof PublishedBundleArtifactsModule>(
		'#worker/package-runtime/published-bundle-artifacts.ts',
	)
	return {
		...actual,
		...publishedBundleArtifactsRepoSessionMocks(mockModule),
	}
})

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (
		...args: Parameters<typeof SavedPackageRepo.getSavedPackageById>
	) => mockModule.getSavedPackageById(...args),
}))

vi.mock('#worker/package-runtime/package-app-authority.ts')
vi.mock('#worker/package-registry/service.ts', () => ({
	refreshSavedPackageProjection: vi.fn(async () => undefined),
}))

const needsGate = vi.hoisted(() => ({
	requireCredentialNeedsApproval: vi.fn(
		async (): Promise<CredentialNeedsApproval.CredentialNeedsApprovalRequired | null> =>
			null,
	),
}))

vi.mock(
	'#worker/credentials/credential-needs-approval.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof CredentialNeedsApproval>()),
		requireCredentialNeedsApproval: needsGate.requireCredentialNeedsApproval,
	}),
)

vi.mock('#worker/repo/identity-icon.ts', () => ({
	refreshIdentityIconForSource: vi.fn(async () => undefined),
}))

vi.mock('#worker/community/community-icon.ts', () => ({
	refreshCommunityIconForPackagePublish: vi.fn(async () => undefined),
}))

vi.mock('#worker/storage-buckets/service.ts', () => ({
	deleteStorageBucketInventory: (
		...args: Parameters<typeof StorageBuckets.deleteStorageBucketInventory>
	) => mockModule.deleteStorageBucketInventory(...args),
	maybeRefreshStorageBucketEstimate: (
		...args: Parameters<typeof StorageBuckets.maybeRefreshStorageBucketEstimate>
	) => mockModule.maybeRefreshStorageBucketEstimate(...args),
	registerStorageBucketAndWait: (
		...args: Parameters<typeof StorageBuckets.registerStorageBucketAndWait>
	) => mockModule.registerStorageBucketAndWait(...args),
	storageBucketInventoryExists: (
		...args: Parameters<typeof StorageBuckets.storageBucketInventoryExists>
	) => mockModule.storageBucketInventoryExists(...args),
	repoSessionStorageBucketId: (sessionId: string) =>
		`repo-session:${sessionId}`,
}))

const { RepoSession } = await import('./repo-session-do.ts')
type RepoSessionInstance = InstanceType<typeof RepoSession>

const session = { sessionId: 'session-1', userId: ownerIdFromStored('user-1') }
const userPackageJson =
	'{"name":"@user/demo","exports":{".":"./src/index.ts"},"kody":{"id":"demo","description":"Demo"}}'

function repoSession(
	env: Env = createEnv(),
	state = createDurableObjectState(),
) {
	return new RepoSession(state, env)
}

function kvEnv(kv: unknown = {}) {
	return { ...createEnv(), BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
}

function sourceRow(overrides: Record<string, unknown> = {}) {
	return {
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'package-package-1',
		published_commit: 'commit-1',
		indexed_commit: null,
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-04-18T00:00:00.000Z',
		updated_at: '2026-04-18T00:00:00.000Z',
		...overrides,
	}
}

function seedWorkspace(
	files: Record<string, string | null>,
	fallback: string | null = '',
) {
	mockModule.workspaceGlob.mockResolvedValue(
		Object.keys(files).map((path) => ({
			type: 'file',
			path: `/session/${path}`,
		})) as never,
	)
	mockModule.workspaceReadFile.mockImplementation(async (path) => {
		const relative = path.replace(/^\/session\//, '')
		return relative in files ? files[relative]! : fallback
	})
}

function preparePublish(
	headCommit: string,
	files: Record<string, string | null>,
	fallback: string | null = '',
) {
	setCommonSessionFixtures()
	mockModule.gitState.headCommit = headCommit
	mockModule.gitState.statusEntries = [{ status: 'modified' }]
	seedWorkspace(files, fallback)
}

function publish(
	options: Partial<Parameters<RepoSessionInstance['publishSession']>[0]> = {},
	env: Env = kvEnv(),
	state = createDurableObjectState(),
) {
	return repoSession(env, state).publishSession({
		...session,
		force: true,
		...options,
	})
}

function publishExternal(
	options: Partial<
		Parameters<RepoSessionInstance['publishFromExternalRef']>[0]
	> = {},
	env: Env = kvEnv(),
) {
	return repoSession(env).publishFromExternalRef({
		sessionId: 'external-publish-source-1',
		sourceId: 'source-1',
		userId: ownerIdFromStored('user-1'),
		newCommit: 'commit-new',
		...options,
	})
}

function mockExternalClone(overrides: Record<string, unknown> = {}) {
	mockModule.cloneExternalPublishWorkspace.mockResolvedValueOnce({
		...createExternalClone('commit-new'),
		collectFiles: async () => ({
			files: {
				'package.json': externalPackageJson,
				'index.ts': 'export const ready = true\n',
			},
			ignoredPaths: [],
		}),
		...overrides,
	} as never)
}

const externalPackageJson =
	'{"name":"@kody/demo","exports":{".":"./index.ts"},"kody":{"id":"demo","description":"Demo"}}'

test('publishSession persists the workspace snapshot to BUNDLE_ARTIFACTS_KV for downstream readers and never leaves inconsistent published commits when snapshot collection or persistence fails', async () => {
	const packageFiles = {
		'package.json': userPackageJson,
		'src/index.ts': 'export default {}',
	}
	const publishChecked = async (
		headCommit: string,
		files: Record<string, string | null>,
		options: { fallback?: string | null; setup?: () => void } = {},
	) => {
		preparePublish(headCommit, files, options.fallback ?? '')
		options.setup?.()
		const hashed = Object.fromEntries(
			Object.entries(files).filter(
				(entry): entry is [string, string] => typeof entry[1] === 'string',
			),
		)
		return publish({ force: false }, kvEnv(), await checkedPublishState(hashed))
	}

	await expect(
		publishChecked('commit-published-fail', packageFiles, {
			setup() {
				mockModule.writePublishedSourceSnapshot.mockRejectedValueOnce(
					new Error('kv write failed'),
				)
			},
		}),
	).rejects.toThrow('kv write failed')
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()

	await expect(
		publishChecked(
			'commit-published-collect-fail',
			{ 'package.json': userPackageJson, 'src/index.ts': null },
			{ fallback: null },
		),
	).rejects.toThrow(/Failed to read repo session file/)
	expect(mockModule.writePublishedSourceSnapshot).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()

	consoleWarn.mockImplementation(() => {})
	const files = {
		...packageFiles,
		'.git/config': '',
	}
	preparePublish('commit-published-new', files)
	mockModule.workspaceGlob.mockClear()
	mockModule.workspaceReadFileBytes.mockClear()
	mockModule.workspaceReadFile.mockClear()
	mockModule.writePublishedSourceSnapshot.mockClear()
	mockModule.moveEntitySourcePublishedCommit.mockClear()
	await publish(
		{ force: false },
		kvEnv(),
		await checkedPublishState(packageFiles),
	)
	const writeOrder =
		mockModule.writePublishedSourceSnapshot.mock.invocationCallOrder[0]
	const updateOrder =
		mockModule.moveEntitySourcePublishedCommit.mock.invocationCallOrder[0]
	expect(writeOrder).toBeDefined()
	expect(updateOrder).toBeDefined()
	expect(writeOrder!).toBeLessThan(updateOrder!)
	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({
			source: expect.objectContaining({
				id: 'source-1',
				published_commit: 'commit-published-new',
			}),
			files: packageFiles,
		}),
	)
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			id: 'source-1',
			publishedCommit: 'commit-published-new',
		}),
	)
	expect(mockModule.workspaceGlob).toHaveBeenCalledTimes(1)
	expect(mockModule.workspaceReadFileBytes).toHaveBeenCalledTimes(
		Object.keys(packageFiles).length,
	)
	expect(
		mockModule.workspaceReadFile.mock.calls.filter(
			([path]) => path === '/session/package.json',
		),
	).toHaveLength(1)
	expect(consoleWarn).toHaveBeenCalledWith(
		expect.stringContaining('publish_git_note'),
		expect.anything(),
	)
})

test('publishFromExternalRef rejects stale expected HEAD values and checks fast-forward ancestry through the ephemeral clone', async () => {
	setCommonSessionFixtures()
	mockExternalClone()
	await expect(
		publishExternal(
			{ newCommit: 'commit-stale', expectedHead: 'commit-stale' },
			createEnv(),
		),
	).rejects.toThrow(
		'The package\'s Artifacts HEAD moved from "commit-stale" to "commit-new" while publishing. Retry the publish (or re-run so the newest pushed commit publishes).',
	)
	expect(mockModule.resolveArtifactDefaultBranchHead).not.toHaveBeenCalled()

	consoleWarn.mockImplementation(() => {})
	setCommonSessionFixtures()
	vi.mocked(recordPackageAppPublisher).mockResolvedValue(true)
	vi.mocked(recordPackageAppPublisherUnknown).mockResolvedValue(true)
	mockModule.getEntitySourceById.mockResolvedValue(
		sourceRow({
			repo_id: 'source-repo',
			published_commit: 'commit-old',
		}),
	)
	const isAncestorCommit = vi.fn(
		async ({ ancestor, descendant }) =>
			ancestor === 'commit-old' && descendant === 'commit-new',
	)
	mockExternalClone({ isAncestorCommit })

	const result = await publishExternal({ deferBundleCheckToRebuild: true })

	expect(result).toEqual(
		expect.objectContaining({
			status: 'published',
			phase_timings: expect.objectContaining({ clone_ms: expect.any(Number) }),
		}),
	)
	expect(mockModule.runRepoChecks).toHaveBeenCalledWith(
		expect.objectContaining({ deferBundleCheckToRebuild: true }),
	)
	expect(mockModule.workspaceGlob).not.toHaveBeenCalled()
	expect(isAncestorCommit).toHaveBeenCalledWith({
		ancestor: 'commit-old',
		descendant: 'commit-new',
	})
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ publishedCommit: 'commit-new' }),
	)
	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({
			files: {
				'package.json': externalPackageJson,
				'index.ts': 'export const ready = true\n',
			},
		}),
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		'publish_git_note failed',
		expect.objectContaining({
			scope: 'repo.publishFromExternalRef.publish-git-note',
		}),
	)
})

test('a merge-request publish without a caller baseUrl checks and projects against the app origin, never the repo source root', async () => {
	consoleWarn.mockImplementation(() => {})
	setCommonSessionFixtures()
	vi.mocked(recordPackageAppPublisher).mockResolvedValue(true)
	vi.mocked(recordPackageAppPublisherUnknown).mockResolvedValue(true)
	mockModule.getEntitySourceById.mockResolvedValue(
		sourceRow({
			repo_id: 'source-repo',
			published_commit: 'commit-old',
			source_root: '/',
		}),
	)
	mockExternalClone({ isAncestorCommit: vi.fn(async () => true) })
	const beforeFinalize = vi.fn(async () => undefined)

	const result = await publishExternal(
		{
			branch: 'kody/merge/mr-1',
			expectedHead: 'commit-new',
			protectedMainMerge: true,
			credentialNeedsApproved: true,
			requestedByUserId: 'person-merger',
			beforeFinalize,
		},
		{ ...createEnv(), APP_BASE_URL: 'https://preview.kody.test' } as Env,
	)

	expect(result).toEqual(expect.objectContaining({ status: 'published' }))
	expect(beforeFinalize).toHaveBeenCalledTimes(1)
	expect(mockModule.runRepoChecks).toHaveBeenCalledWith(
		expect.objectContaining({ baseUrl: 'https://preview.kody.test' }),
	)
	const { refreshSavedPackageProjection } =
		await import('#worker/package-registry/service.ts')
	expect(refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({ baseUrl: 'https://preview.kody.test' }),
	)
})
