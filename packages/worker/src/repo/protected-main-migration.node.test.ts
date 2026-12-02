import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getSavedPackageByIdInAnyOrg: vi.fn(),
	getEntitySourceById: vi.fn(),
	inspectRemote: vi.fn(),
	findPackageAppPusher: vi.fn(),
	listArtifactServerRefs: vi.fn(),
	confirmRemoteRefAtCommit: vi.fn(),
	revokeLongLivedArtifactsWriteTokens: vi.fn(),
	git: {
		branch: vi.fn(),
		push: vi.fn(),
		log: vi.fn(),
	},
	kvPut: vi.fn(),
	openMergeRequest: vi.fn(),
	dbCalls: [] as Array<string>,
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageByIdInAnyOrg: (...args: Array<unknown>) =>
		mocks.getSavedPackageByIdInAnyOrg(...args),
}))
vi.mock('#worker/package-registry/package-publish-lock.ts', () => ({
	isSavedPackageLocked: (value: unknown) => Boolean(value),
}))
vi.mock('#worker/package-runtime/package-app-authority.ts', () => ({
	findPackageAppPusher: (...args: Array<unknown>) =>
		mocks.findPackageAppPusher(...args),
}))
vi.mock('./entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		mocks.getEntitySourceById(...args),
}))
vi.mock('./published-commit-ref-repair.ts', () => ({
	inspectRemote: (...args: Array<unknown>) => mocks.inspectRemote(...args),
}))
vi.mock('./artifacts.ts', () => ({
	buildArtifactsGitAuth: () => ({ username: 'x', password: 'token' }),
	listArtifactServerRefs: (...args: Array<unknown>) =>
		mocks.listArtifactServerRefs(...args),
}))
vi.mock('./confirm-remote-ref.ts', () => ({
	confirmRemoteRefAtCommit: (...args: Array<unknown>) =>
		mocks.confirmRemoteRefAtCommit(...args),
}))
vi.mock('./isomorphic-git-lazy.ts', () => ({
	loadIsomorphicGit: async () => ({ git: mocks.git, http: {} }),
}))
vi.mock('./artifacts-tokens.ts', () => ({
	revokeLongLivedArtifactsWriteTokens: (...args: Array<unknown>) =>
		mocks.revokeLongLivedArtifactsWriteTokens(...args),
}))

const { migrateProtectedMainPackage } =
	await import('./protected-main-migration.ts')

const publishedCommit = 'b'.repeat(40)
const mainHead = 'a'.repeat(40)
const ownerUserId = 'owner-1'
const packageId = 'package-1'
const sourceId = 'source-1'
const source = {
	id: sourceId,
	user_id: ownerUserId,
	entity_kind: 'package',
	entity_id: packageId,
	repo_id: 'repo-1',
	published_commit: publishedCommit,
	manifest_path: 'package.json',
	source_root: '/',
}
const savedPackage = {
	id: packageId,
	userId: ownerUserId,
	sourceId,
	lockedAt: '2026-08-28T12:00:00.000Z',
}
const refs = [
	{ ref: 'refs/heads/main', oid: mainHead },
	{ ref: 'refs/heads/other', oid: publishedCommit },
]
const workspace = { fs: {}, dir: '/repo' }
const appDb = {
	prepare: (sql: string) => {
		mocks.dbCalls.push(sql)
		return {
			bind: (..._values: Array<unknown>) => ({
				first: async () => ({ user_id: 'owner-person-1' }),
				run: async () => ({ success: true }),
			}),
		}
	},
}
const env = {
	APP_DB: appDb,
	BUNDLE_ARTIFACTS_KV: { put: mocks.kvPut },
} as unknown as Env

function setup(remoteRefs = refs) {
	mocks.getSavedPackageByIdInAnyOrg.mockResolvedValue(savedPackage)
	mocks.getEntitySourceById.mockResolvedValue(source)
	mocks.inspectRemote.mockResolvedValue({
		defaultBranch: 'main',
		defaultBranchHead: mainHead,
		refs: remoteRefs,
		remote: 'https://artifacts.test/repo.git',
		token: 'redacted',
		workspace,
		gitApi: { git: mocks.git, http: {} },
	})
	mocks.findPackageAppPusher.mockResolvedValue('pusher-person-1')
	mocks.listArtifactServerRefs.mockResolvedValue(remoteRefs)
	mocks.confirmRemoteRefAtCommit.mockResolvedValue(undefined)
	mocks.revokeLongLivedArtifactsWriteTokens.mockResolvedValue({
		checked: 3,
		revoked: 2,
		wouldRevoke: 2,
	})
	mocks.git.branch.mockResolvedValue(undefined)
	mocks.git.push.mockResolvedValue(undefined)
	mocks.git.log.mockResolvedValue([
		{ oid: mainHead, commit: { message: 'New changes\nBody' } },
		{ oid: 'c'.repeat(40), commit: { message: 'Earlier changes' } },
		{ oid: publishedCommit, commit: { message: 'Published baseline' } },
	])
	mocks.kvPut.mockResolvedValue(undefined)
	mocks.openMergeRequest.mockResolvedValue({
		id: 'request-1',
		url: 'https://kody.test/@owner/pkg?merge_request=request-1',
	})
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.dbCalls.length = 0
	setup()
})

test('dry-run identifies pending main changes without writing or opening a request', async () => {
	const result = await migrateProtectedMainPackage({
		env,
		packageId,
		dryRun: true,
		openMergeRequest: mocks.openMergeRequest,
	})

	expect(result).toMatchObject({
		outcome: 'pending',
		defaultBranch: 'main',
		defaultBranchHead: mainHead,
		pendingBranch: `pending/${mainHead.slice(0, 12)}`,
		pendingCommit: mainHead,
		tokensWouldRevoke: 2,
	})
	expect(mocks.inspectRemote).toHaveBeenCalledWith(
		expect.objectContaining({ scope: 'read', keepWorkspace: false }),
	)
	expect(mocks.kvPut).not.toHaveBeenCalled()
	expect(mocks.openMergeRequest).not.toHaveBeenCalled()
})

test('never-published locked packages are reported without inspecting refs', async () => {
	mocks.getEntitySourceById.mockResolvedValue({
		...source,
		published_commit: null,
	})

	await expect(
		migrateProtectedMainPackage({ env, packageId, dryRun: true }),
	).resolves.toMatchObject({ outcome: 'never_published' })
	expect(mocks.inspectRemote).not.toHaveBeenCalled()
})

test('apply stops before backup or push when the published commit is unavailable', async () => {
	mocks.inspectRemote.mockRejectedValue(
		new Error(`Published commit "${publishedCommit}" could not be fetched.`),
	)

	await expect(
		migrateProtectedMainPackage({
			env,
			packageId,
			dryRun: false,
			openMergeRequest: mocks.openMergeRequest,
		}),
	).rejects.toThrow(
		`Published commit "${publishedCommit}" could not be fetched.`,
	)

	expect(mocks.inspectRemote).toHaveBeenCalledWith(
		expect.objectContaining({
			scope: 'write',
			keepWorkspace: true,
			requirePublishedCommit: true,
		}),
	)
	expect(mocks.kvPut).not.toHaveBeenCalled()
	expect(mocks.git.branch).not.toHaveBeenCalled()
	expect(mocks.git.push).not.toHaveBeenCalled()
	expect(mocks.openMergeRequest).not.toHaveBeenCalled()
})

test('apply revokes long-lived tokens when main already equals published', async () => {
	setup([{ ref: 'refs/heads/main', oid: publishedCommit }])
	mocks.inspectRemote.mockResolvedValue({
		defaultBranch: 'main',
		defaultBranchHead: publishedCommit,
		refs: [{ ref: 'refs/heads/main', oid: publishedCommit }],
		remote: 'https://artifacts.test/repo.git',
		token: 'redacted',
		workspace,
		gitApi: { git: mocks.git, http: {} },
	})

	const result = await migrateProtectedMainPackage({
		env,
		packageId,
		dryRun: false,
	})

	expect(result).toMatchObject({
		outcome: 'consistent',
		tokensChecked: 3,
		tokensRevoked: 2,
		tokensWouldRevoke: 2,
	})
	expect(mocks.revokeLongLivedArtifactsWriteTokens).toHaveBeenCalledWith(
		env,
		'repo-1',
		expect.objectContaining({ dryRun: false }),
	)
	expect(mocks.openMergeRequest).not.toHaveBeenCalled()
})

test('apply backs up refs, opens a pending request, and resets only the unchanged main', async () => {
	const result = await migrateProtectedMainPackage({
		env,
		packageId,
		dryRun: false,
		openMergeRequest: mocks.openMergeRequest,
	})

	expect(result).toMatchObject({
		outcome: 'migrated',
		pendingBranch: `pending/${mainHead.slice(0, 12)}`,
		requestId: 'request-1',
		backupKey: expect.stringContaining(
			`protected-main-migration:v1:${sourceId}`,
		),
		tokensChecked: 3,
		tokensRevoked: 2,
	})
	const backup = JSON.parse(String(mocks.kvPut.mock.calls[0]?.[1])) as {
		source: typeof source
		defaultBranch: string
		defaultBranchHead: string
		refs: typeof refs
	}
	expect(backup).toMatchObject({
		source,
		defaultBranch: 'main',
		defaultBranchHead: mainHead,
		refs,
	})
	expect(mocks.openMergeRequest).toHaveBeenCalledWith(
		expect.objectContaining({
			actorUserId: 'pusher-person-1',
			branch: `pending/${mainHead.slice(0, 12)}`,
			title: 'Changes waiting on main',
			baseCommit: publishedCommit,
			headCommit: mainHead,
			description: expect.stringContaining('- New changes'),
		}),
	)
	expect(mocks.git.push).toHaveBeenCalledWith(
		expect.objectContaining({
			ref: `pending/${mainHead.slice(0, 12)}`,
			remoteRef: `pending/${mainHead.slice(0, 12)}`,
			force: false,
		}),
	)
	expect(mocks.confirmRemoteRefAtCommit).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'main', commit: publishedCommit }),
	)
})

test('apply reuses an existing pending branch when it already points at main head', async () => {
	const pendingBranch = `pending/${mainHead.slice(0, 12)}`
	setup([...refs, { ref: `refs/heads/${pendingBranch}`, oid: mainHead }])

	const result = await migrateProtectedMainPackage({
		env,
		packageId,
		dryRun: false,
		openMergeRequest: mocks.openMergeRequest,
	})

	expect(result).toMatchObject({ outcome: 'migrated', pendingBranch })
	expect(mocks.openMergeRequest).toHaveBeenCalledWith(
		expect.objectContaining({ branch: pendingBranch, headCommit: mainHead }),
	)
	expect(mocks.git.branch).not.toHaveBeenCalledWith(
		expect.objectContaining({ ref: pendingBranch }),
	)
	expect(mocks.git.push).not.toHaveBeenCalledWith(
		expect.objectContaining({ ref: pendingBranch }),
	)
	expect(mocks.confirmRemoteRefAtCommit).toHaveBeenCalledWith(
		expect.objectContaining({ ref: pendingBranch, commit: mainHead }),
	)
})

test('apply chooses the next unused pending branch when earlier refs point elsewhere', async () => {
	const pendingBranch = `pending/${mainHead.slice(0, 12)}`
	const refsWithCollisions = [
		...refs,
		{ ref: `refs/heads/${pendingBranch}`, oid: 'c'.repeat(40) },
		{ ref: `refs/heads/${pendingBranch}-2`, oid: 'd'.repeat(40) },
	]
	setup(refsWithCollisions)

	const result = await migrateProtectedMainPackage({
		env,
		packageId,
		dryRun: false,
		openMergeRequest: mocks.openMergeRequest,
	})

	expect(result).toMatchObject({
		outcome: 'migrated',
		pendingBranch: `${pendingBranch}-3`,
	})
	expect(mocks.git.branch).toHaveBeenCalledWith(
		expect.objectContaining({
			ref: `${pendingBranch}-3`,
			object: mainHead,
			force: false,
		}),
	)
	expect(mocks.git.push).toHaveBeenCalledWith(
		expect.objectContaining({
			ref: `${pendingBranch}-3`,
			remoteRef: `${pendingBranch}-3`,
			force: false,
		}),
	)
	expect(mocks.git.push).not.toHaveBeenCalledWith(
		expect.objectContaining({ ref: pendingBranch }),
	)
	expect(mocks.git.push).not.toHaveBeenCalledWith(
		expect.objectContaining({ ref: `${pendingBranch}-2` }),
	)
})

test('apply leaves a concurrently moved default branch unchanged', async () => {
	mocks.listArtifactServerRefs.mockResolvedValue([
		{ ref: 'refs/heads/main', oid: 'd'.repeat(40) },
	])

	const result = await migrateProtectedMainPackage({
		env,
		packageId,
		dryRun: false,
		openMergeRequest: mocks.openMergeRequest,
	})

	expect(result.outcome).toBe('main_moved')
	expect(mocks.git.push).toHaveBeenCalledTimes(1)
	expect(mocks.confirmRemoteRefAtCommit).toHaveBeenCalledTimes(1)
})
