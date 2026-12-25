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
import type * as StorageBuckets from '#worker/storage-buckets/service.ts'
import {
	repoSessionMockModule as mockModule,
	publishedBundleArtifactsRepoSessionMocks,
	createDurableObjectState,
	createEnv,
	sessionRow,
	setCommonSessionFixtures,
	stubPackageSourceForOpenSession,
} from '#worker/test-support/repo-session-do.ts'
import {
	isRepoSessionEmptyPublishMessage,
	isRepoSessionEmptyBaseMovedMessage,
	isRepoSessionSourceBranchMismatchMessage,
} from './repo-session-caller-error.ts'
import { isMcpCallerError } from '#worker/errors/caller-error.ts'

const mockIsDescendent = vi.hoisted(() => vi.fn(async () => true))
const mockLoadLockedSavedPackage = vi.hoisted(() =>
	vi.fn(async (_input: unknown): Promise<unknown> => null),
)

vi.mock(
	'#worker/package-registry/package-publish-lock.ts',
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		loadLockedSavedPackage: (input: unknown) =>
			mockLoadLockedSavedPackage(input),
	}),
)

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
		// applyEditPlan persists caller-planned contents. Sequential same-path
		// composition is planned in Kody before this backend sees the batch.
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
			isDescendent: (..._args: Parameters<typeof git.isDescendent>) =>
				mockIsDescendent(),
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
	runRepoSourceWalkChecks: async () => ({
		ok: true,
		message: '',
		sourceFiles: {},
	}),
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
const { insertRepoSession } = await import('./repo-sessions.ts')

const owner = ownerIdFromStored('user-1')
const session = { sessionId: 'session-1', userId: owner }
const emptyRepoSource = {
	id: 'source-1',
	user_id: 'user-1',
	entity_kind: 'repo',
	entity_id: 'repo-1',
	repo_id: 'source-repo',
	published_commit: null,
	manifest_path: 'package.json',
	source_root: '/',
}
const unbornHead = () =>
	Object.assign(new Error('Could not find refs/heads/sessions/session1.'), {
		code: 'NotFoundError',
	})

function stubEmptyRepoSession() {
	setCommonSessionFixtures()
	mockModule.getRepoSessionById.mockResolvedValue(
		sessionRow({ base_commit: '', last_checkpoint_commit: null }),
	)
	mockModule.getEntitySourceById.mockResolvedValue(emptyRepoSource)
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: null,
	})
	mockModule.git.log.mockRejectedValue(unbornHead())
	mockModule.rawResolveRef.mockRejectedValue(unbornHead())
}

test('openSession on a plain repo with no commits starts from an empty tree', async () => {
	stubPackageSourceForOpenSession()
	mockModule.getEntitySourceById.mockResolvedValue(emptyRepoSource)
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: null,
	})
	mockModule.resolveArtifactSourceRepo.mockResolvedValue({
		info: vi.fn(async () => ({
			defaultBranch: 'main',
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		})),
		createToken: vi.fn(async () => ({
			plaintext: 'art_source_secret?expires=1760000100',
		})),
	})

	const opened = await new RepoSession(
		createDurableObjectState(),
		createEnv(),
	).openSession({
		...session,
		sourceId: 'source-1',
		baseUrl: 'https://example.com',
	})

	expect(mockModule.git.clone).not.toHaveBeenCalled()
	expect(mockModule.git.push).not.toHaveBeenCalled()
	expect(mockModule.git.init).toHaveBeenCalledWith({
		dir: '/session',
		defaultBranch: opened.session_branch,
	})
	expect(mockModule.git.remote).toHaveBeenCalledWith({
		dir: '/session',
		add: {
			name: 'origin',
			url: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		},
	})
	expect(insertRepoSession).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ base_commit: '', source_branch: 'main' }),
	)
})

test('publishing an empty-repo session makes the first commit, and rejects an empty tree as a caller error', async () => {
	stubEmptyRepoSession()
	const repo = new RepoSession(createDurableObjectState(), createEnv())
	const emptyPublish = repo.publishSession(session)
	await expect(emptyPublish).rejects.toThrow('has no files to publish yet')
	const emptyError = await emptyPublish.catch((error: Error) => error)
	expect(isRepoSessionEmptyPublishMessage((emptyError as Error).message)).toBe(
		true,
	)
	expect(mockModule.rawPush).not.toHaveBeenCalled()

	mockModule.gitState.statusEntries = [{ status: 'new, untracked' }]
	mockModule.gitState.headCommit = 'commit-initial'
	mockModule.workspaceGlob.mockResolvedValue([
		{ type: 'file', path: '/session/README.md' },
	] as never)
	mockModule.workspaceReadFile.mockResolvedValue('# Hello\n')
	// The git note is best-effort; the mocked filesystem cannot write it.
	consoleWarn.mockImplementation(() => {})
	const result = await repo.publishSession(session)
	expect(result).toMatchObject({
		status: 'ok',
		publishedCommit: 'commit-initial',
	})
	expect(mockModule.rawPush).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'sessions/session1', remoteRef: 'main' }),
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		'publish_git_note failed',
		expect.anything(),
	)
})

test('rebase and restore on a still-empty repo session do not touch git history', async () => {
	stubEmptyRepoSession()
	const repo = new RepoSession(createDurableObjectState(), createEnv())
	await expect(repo.rebaseSession(session)).resolves.toEqual({
		ok: true,
		sessionId: 'session-1',
		baseCommit: '',
		headCommit: null,
		merged: false,
	})
	expect(mockModule.rawFetch).not.toHaveBeenCalled()

	mockModule.resolveArtifactSourceHead.mockResolvedValueOnce({
		branch: 'main',
		commit: 'commit-other-writer',
	})
	const unrelated = await repo
		.rebaseSession(session)
		.catch((error: Error) => error)
	expect(isRepoSessionEmptyBaseMovedMessage((unrelated as Error).message)).toBe(
		true,
	)
	expect(mockModule.rawFetch).not.toHaveBeenCalled()

	const restore = repo.restoreFiles({ ...session, paths: ['README.md'] })
	await expect(restore).rejects.toThrow(/opened on an empty repo/)
	const restoreError = await restore.catch((error: Error) => error)
	expect(isMcpCallerError(restoreError)).toBe(true)
})

test('publishing an empty-repo session after another writer committed asks for a new session', async () => {
	stubEmptyRepoSession()
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-other-writer',
	})
	mockModule.gitState.statusEntries = [{ status: 'new, untracked' }]
	const publish = new RepoSession(
		createDurableObjectState(),
		createEnv(),
	).publishSession(session)
	const error = await publish.catch((caught: Error) => caught)
	expect(isRepoSessionEmptyBaseMovedMessage((error as Error).message)).toBe(
		true,
	)
	expect((error as Error).message).toContain('repoOpenSession')
	expect(mockModule.rawPush).not.toHaveBeenCalled()
})

test('openSession on an empty plain repo rejects a default_branch other than the repo default', async () => {
	stubPackageSourceForOpenSession()
	mockModule.getEntitySourceById.mockResolvedValue(emptyRepoSource)
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: null,
	})
	mockModule.resolveArtifactSourceRepo.mockResolvedValue({
		info: vi.fn(async () => ({
			defaultBranch: 'main',
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		})),
		createToken: vi.fn(async () => ({
			plaintext: 'art_source_secret?expires=1760000100',
		})),
	})
	const open = new RepoSession(
		createDurableObjectState(),
		createEnv(),
	).openSession({
		...session,
		sourceId: 'source-1',
		defaultBranch: 'trunk',
		baseUrl: 'https://example.com',
	})
	const error = await open.catch((caught: Error) => caught)
	expect(
		isRepoSessionSourceBranchMismatchMessage((error as Error).message),
	).toBe(true)
	expect(insertRepoSession).not.toHaveBeenCalled()
})
