import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { buildUnknownRequestedCommitMessage } from '#worker/repo/requested-commit-error.ts'

const mockModule = vi.hoisted(() => ({
	writablePackage: null as null | {
		id: string
		userId: string
		name: string
		kodyId: string
		description: string
		tags: Array<string>
		searchText: string | null
		sourceId: string
		hasApp: boolean
		hidden: boolean
		isPrivate: boolean
		isInternetVisible: boolean
		lockedAt: string | null
		createdAt: string
		updatedAt: string
	},
	setSavedPackageLockedAt: vi.fn(),
	guestWebsiteWriteError: vi.fn(),
	runProtectedMainMigrationForPackage: vi.fn(),
	reloadAccountPackagesAfterWrite: vi.fn(),
	getEntitySourceById: vi.fn(),
	resolveArtifactSourceHead: vi.fn(),
	publishFromExternalRef: vi.fn(),
	checkExternalRef: vi.fn(),
	getCommunityListingByOwnerAndPackage: vi.fn(),
	loadPublicTreeFiles: vi.fn(async (_input: { commit: string | null }) => ({
		files: {} as Record<string, string>,
		fromListingSnapshot: false,
	})),
	readArtifactTreeAtCommit: vi.fn(
		async (_input: { commit: string }): Promise<Record<string, string>> => ({}),
	),
}))

vi.mock('#worker/guest/guest-policy.ts', () => ({
	guestWebsiteWriteError: mockModule.guestWebsiteWriteError,
}))

vi.mock('#app/account-package-write-access.ts', () => ({
	loadWritableAccountSavedPackage: vi.fn(
		async (input: { user: { mcpUser: { userId: string } } }) => {
			if (!mockModule.writablePackage) {
				return {
					ok: false as const,
					response: new Response(
						JSON.stringify({ ok: false, error: 'Package not found.' }),
						{ status: 404 },
					),
				}
			}
			return {
				ok: true as const,
				package: {
					savedPackage: mockModule.writablePackage,
					ownerUserId: mockModule.writablePackage.userId,
					actorUserId: input.user.mcpUser.userId,
				},
			}
		},
	),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	setSavedPackageLockedAt: mockModule.setSavedPackageLockedAt,
}))
vi.mock('#worker/package-capabilities/package-merge-requests.ts', () => ({
	runProtectedMainMigrationForPackage:
		mockModule.runProtectedMainMigrationForPackage,
}))
vi.mock('#app/account-packages-data.ts', () => ({
	reloadAccountPackagesAfterWrite: (...args: Array<unknown>) =>
		mockModule.reloadAccountPackagesAfterWrite(...args),
}))
vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForOrg: vi.fn(async () => ({
		org: { id: ownerIdFromStored('user-1'), slug: 'user' },
		role: 'owner' as const,
	})),
}))
vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: mockModule.getEntitySourceById,
}))
vi.mock('#worker/repo/artifacts.ts', () => ({
	resolveArtifactSourceHead: mockModule.resolveArtifactSourceHead,
}))
vi.mock('#app/package-files-data.ts', () => ({
	loadPublicTreeFiles: mockModule.loadPublicTreeFiles,
}))
vi.mock('#worker/repo/artifact-file.ts', () => ({
	readArtifactTreeAtCommit: mockModule.readArtifactTreeAtCommit,
}))
vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: () => ({
		publishFromExternalRef: mockModule.publishFromExternalRef,
		checkExternalRef: mockModule.checkExternalRef,
	}),
}))
vi.mock('#worker/community/repo.ts', () => ({
	getCommunityListingByOwnerAndPackage: (...args: Array<unknown>) =>
		mockModule.getCommunityListingByOwnerAndPackage(...args),
}))
vi.mock('#worker/app-base-url.ts', () => ({
	getAppBaseUrl: () => 'https://example.com',
}))

const {
	lockAccountPackage,
	unlockAccountPackage,
	approveAccountPackagePublish,
	checkAccountPackagePublishCommit,
	loadAccountPackageApprovePublishData,
} = await import('./account-package-publish-lock.ts')

type ActionInput = Parameters<typeof lockAccountPackage>[0]

const env = { APP_DB: {} as D1Database } as Env
const user = {
	email: 'user@example.com',
	username: 'user',
	mcpUser: {
		userId: personIdFromStored('user-1'),
		email: 'user@example.com',
		username: 'user',
		displayName: 'User',
	},
} as ActionInput['user']

const fullCommit = '0123456789abcdef0123456789abcdef01234567'
const unknownCommit = 'fedcba9876543210fedcba9876543210fedcba98'
const shortCommit = '35aaf10'

const unlockedPackage = {
	id: 'pkg-1',
	userId: ownerIdFromStored('user-1'),
	name: '@user/notes',
	kodyId: 'notes',
	description: 'Notes',
	tags: [],
	searchText: null,
	sourceId: 'source-1',
	hasApp: false,
	hidden: false,
	isPrivate: false,
	isInternetVisible: false,
	lockedAt: null,
	createdAt: '2026-08-01T00:00:00.000Z',
	updatedAt: '2026-08-01T00:00:00.000Z',
}
const lockedPackage = {
	...unlockedPackage,
	lockedAt: '2026-08-28T12:00:00.000Z',
}

function sourceRow(publishedCommit: string) {
	return {
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'pkg-1',
		repo_id: 'repo-1',
		published_commit: publishedCommit,
		manifest_path: 'package.json',
		source_root: '/',
	}
}

function act(input: {
	action: string
	packageId: string
	commit?: string
	target?: 'head' | 'pinned'
}) {
	const context = {
		env,
		request: new Request('https://example.com/_serverFn/package', {
			method: 'POST',
		}),
		user,
		packageId: input.packageId,
	}
	if (input.action === 'lock') return lockAccountPackage(context)
	if (input.action === 'unlock') return unlockAccountPackage(context)
	return approveAccountPackagePublish({
		...context,
		commit: input.commit ?? '',
		target: input.target,
	})
}

function loadApprove(commit?: string) {
	const query = commit ? `?commit=${commit}` : ''
	return loadAccountPackageApprovePublishData({
		env,
		request: new Request(
			`https://example.com/@test-user/discord-gateway/approve-publish${query}`,
		),
		user,
		packageId: 'pkg-1',
	})
}

async function loadApproveOk(commit?: string) {
	mockModule.getCommunityListingByOwnerAndPackage.mockResolvedValue(null)
	const loaded = await loadApprove(commit)
	if (!loaded.ok) throw new Error('expected loader success')
	return loaded
}

test('guest publish approval allows private promotion but blocks public exposure', async () => {
	const input = {
		action: 'approve-publish',
		packageId: 'pkg-1',
		commit: fullCommit,
	}
	mockModule.guestWebsiteWriteError.mockClear()
	mockModule.publishFromExternalRef.mockClear().mockResolvedValueOnce({
		status: 'already_published',
		published_commit: fullCommit,
	})
	mockModule.getEntitySourceById.mockResolvedValueOnce(sourceRow(fullCommit))
	mockModule.writablePackage = { ...unlockedPackage, isPrivate: true }
	expect((await act(input)).status).toBe(200)
	expect(mockModule.guestWebsiteWriteError).not.toHaveBeenCalled()
	expect(mockModule.publishFromExternalRef).toHaveBeenCalledTimes(1)

	for (const exposure of [
		{ isPrivate: false, isInternetVisible: false },
		{ isPrivate: true, isInternetVisible: true },
	]) {
		mockModule.writablePackage = { ...unlockedPackage, ...exposure }
		mockModule.guestWebsiteWriteError.mockResolvedValueOnce(
			new Error('Claim account'),
		)
		expect((await act(input)).status).toBe(403)
		expect(mockModule.guestWebsiteWriteError).toHaveBeenLastCalledWith(
			expect.objectContaining({
				capability: { name: 'packagePublishExternalPush' },
			}),
		)
	}
	expect(mockModule.publishFromExternalRef).toHaveBeenCalledTimes(1)
	mockModule.publishFromExternalRef.mockClear()
})

test('website lock migrates protected main and locked packages use merge requests', async () => {
	mockModule.reloadAccountPackagesAfterWrite.mockRejectedValue(
		new Error('Unrelated package list unavailable'),
	)
	mockModule.writablePackage = unlockedPackage
	mockModule.setSavedPackageLockedAt.mockResolvedValue(true)
	mockModule.runProtectedMainMigrationForPackage.mockResolvedValue({
		packageId: 'pkg-1',
		ownerUserId: 'user-1',
		sourceId: 'source-1',
		outcome: 'consistent',
	})

	expect(mockModule.setSavedPackageLockedAt).not.toHaveBeenCalled()

	const lockResponse = await act({ action: 'lock', packageId: 'pkg-1' })
	expect(lockResponse?.status).toBe(200)
	expect(lockResponse?.data).toMatchObject({
		ok: true,
		packageId: 'pkg-1',
		protected_main_migration: { outcome: 'consistent' },
	})
	expect(mockModule.runProtectedMainMigrationForPackage).toHaveBeenCalledWith({
		env,
		packageId: 'pkg-1',
		dryRun: false,
	})
	expect(mockModule.setSavedPackageLockedAt).toHaveBeenCalledWith(env.APP_DB, {
		userId: ownerIdFromStored('user-1'),
		packageId: 'pkg-1',
		lockedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
	})

	mockModule.writablePackage = lockedPackage
	expect((await act({ action: 'lock', packageId: 'pkg-1' }))?.status).toBe(200)
	expect(mockModule.setSavedPackageLockedAt).toHaveBeenCalledTimes(1)

	expect((await act({ action: 'unlock', packageId: 'pkg-1' }))?.status).toBe(
		200,
	)
	expect(mockModule.setSavedPackageLockedAt).toHaveBeenLastCalledWith(
		env.APP_DB,
		{ userId: ownerIdFromStored('user-1'), packageId: 'pkg-1', lockedAt: null },
	)

	mockModule.getEntitySourceById.mockResolvedValue(sourceRow('commit-old'))
	mockModule.publishFromExternalRef.mockResolvedValue({
		status: 'published',
		previous_commit: 'commit-old',
		published_commit: fullCommit,
		manifest: {},
		checks: [],
	})
	const approveBody = {
		action: 'approve-publish',
		packageId: 'pkg-1',
		commit: fullCommit,
	} as const
	expect((await act(approveBody))?.status).toBe(409)
	expect(mockModule.publishFromExternalRef).not.toHaveBeenCalled()
	expect(mockModule.setSavedPackageLockedAt).toHaveBeenCalledTimes(2)

	mockModule.writablePackage = unlockedPackage
	expect((await act(approveBody))?.status).toBe(200)
	const unlockedPublish =
		mockModule.publishFromExternalRef.mock.calls.at(-1)?.[0]
	expect(unlockedPublish).toMatchObject({
		sourceId: 'source-1',
		userId: ownerIdFromStored('user-1'),
		newCommit: fullCommit,
	})
	expect(unlockedPublish).not.toHaveProperty('protectedMainMerge')
	expect(mockModule.reloadAccountPackagesAfterWrite).not.toHaveBeenCalled()

	mockModule.writablePackage = lockedPackage
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: 'deadbeef',
	})
	mockModule.getCommunityListingByOwnerAndPackage.mockResolvedValue(null)
	expect(await loadApprove(fullCommit)).toMatchObject({
		ok: false,
		error: expect.stringContaining(
			'This package is protected. Push changes to a branch and open a merge request:',
		),
	})
})

test('approve-publish resolves HEAD, missing published, and missing HEAD diffs', async () => {
	const publishedCommit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
	const pendingCommit = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
	const emptyDiff = { files: [], omittedCount: 0 }
	const publishedReadmeTree = async (input: {
		commit: string | null
	}): Promise<{
		files: Record<string, string>
		fromListingSnapshot: boolean
	}> => ({
		files:
			input.commit === publishedCommit
				? {
						'README.md': '# published\n',
						'packages/nested/.kodyignore': 'art/',
						'packages/nested/art/old.png': 'ignored snapshot input',
					}
				: {},
		fromListingSnapshot: false,
	})
	mockModule.writablePackage = unlockedPackage
	mockModule.getEntitySourceById.mockResolvedValue({
		...sourceRow(publishedCommit),
		source_root: '/packages/nested',
	})
	mockModule.loadPublicTreeFiles.mockImplementation(publishedReadmeTree)
	mockModule.readArtifactTreeAtCommit.mockImplementation(
		async (input: { commit: string }): Promise<Record<string, string>> =>
			input.commit === pendingCommit
				? {
						'README.md': '# head\n',
						'packages/nested/.kodyignore': 'art/',
					}
				: {},
	)

	const fromArtifacts = await loadApproveOk(pendingCommit)
	expect(fromArtifacts).toMatchObject({ publishedCommit, pendingCommit })
	expect(fromArtifacts.diff.files).toEqual([
		{
			path: 'README.md',
			status: 'modified',
			patch: expect.stringContaining('+# head'),
		},
	])
	expect(mockModule.readArtifactTreeAtCommit).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			repoId: 'repo-1',
			commit: pendingCommit,
			publishSourceRoot: '/packages/nested',
		}),
	)

	mockModule.readArtifactTreeAtCommit.mockRejectedValue(
		new Error('fetch failed'),
	)
	expect((await loadApproveOk(pendingCommit)).diff).toEqual(emptyDiff)

	mockModule.readArtifactTreeAtCommit.mockImplementation(
		async (input: { commit: string }) => {
			if (input.commit === publishedCommit) {
				throw new Error('published fetch failed')
			}
			return { 'README.md': '# head\n' }
		},
	)
	mockModule.loadPublicTreeFiles.mockResolvedValue({
		files: {},
		fromListingSnapshot: false,
	})
	expect((await loadApproveOk(pendingCommit)).diff).toEqual(emptyDiff)

	mockModule.resolveArtifactSourceHead.mockResolvedValue({ commit: null })
	mockModule.loadPublicTreeFiles.mockImplementation(publishedReadmeTree)
	const missingHead = await loadApproveOk()
	expect(missingHead.pendingCommit).toBeNull()
	expect(missingHead.diff).toEqual(emptyDiff)
})

test('approve-publish only warns about unpinned verification unchanged in the pending revision', async () => {
	const publishedCommit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
	const pendingCommit = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
	const verification = {
		type: 'oidc-jwt',
		issuer: 'https://idp.acme.dev',
		jwksUrl: 'https://idp.acme.dev/jwks',
		audience: 'https://hooks.acme.dev/push',
	}
	const manifest = (pin?: { sub?: string; audience?: string }) =>
		JSON.stringify({
			name: '@user/notes',
			exports: { '.': './src/index.ts' },
			kody: {
				description: 'Webhook package',
				webhooks: [
					{
						name: 'push',
						export: '.',
						verification: { ...verification, ...pin },
					},
				],
			},
		})
	mockModule.writablePackage = unlockedPackage
	mockModule.getEntitySourceById.mockResolvedValue(sourceRow(publishedCommit))
	let pending = manifest()
	mockModule.loadPublicTreeFiles.mockImplementation(async ({ commit }) => ({
		files: {
			'package.json': commit === publishedCommit ? manifest() : pending,
		},
		fromListingSnapshot: false,
	}))

	expect(
		(await loadApproveOk(pendingCommit)).oidcWebhookPublishNotice,
	).toContain('Existing oidc-jwt webhooks "push" have no sender pin')
	pending = manifest({ sub: 'acme:push' })
	expect(
		(await loadApproveOk(pendingCommit)).oidcWebhookPublishNotice,
	).toBeNull()
	pending = manifest({ audience: 'https://hooks.acme.dev/other' })
	expect(
		(await loadApproveOk(pendingCommit)).oidcWebhookPublishNotice,
	).toBeNull()
})

test('approve-publish mutation rejects a short commit SHA', async () => {
	mockModule.writablePackage = lockedPackage
	mockModule.getEntitySourceById.mockResolvedValue(sourceRow(fullCommit))
	mockModule.publishFromExternalRef.mockClear()
	const response = await act({
		action: 'approve-publish',
		packageId: 'pkg-1',
		commit: shortCommit,
	})
	expect(response?.status).toBe(400)
	expect(response?.data).toMatchObject({ ok: false })
	expect(response?.data.error).toContain('full commit SHA')
	expect(mockModule.publishFromExternalRef).not.toHaveBeenCalled()
})

test('approve-publish rejects stale HEAD review before dispatching the publish', async () => {
	mockModule.writablePackage = unlockedPackage
	mockModule.getEntitySourceById.mockResolvedValue(sourceRow(fullCommit))
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		commit: 'b'.repeat(40),
	})
	mockModule.publishFromExternalRef.mockClear()
	const response = await act({
		action: 'approve-publish',
		packageId: 'pkg-1',
		commit: fullCommit,
		target: 'head',
	})
	expect(response?.status).toBe(409)
	expect(response?.data.error).toContain('HEAD changed')
	expect(mockModule.publishFromExternalRef).not.toHaveBeenCalled()
})

test('approve-publish mutation returns a distinct error for an unknown full SHA', async () => {
	mockModule.writablePackage = unlockedPackage
	mockModule.getEntitySourceById.mockResolvedValue(sourceRow(fullCommit))
	mockModule.publishFromExternalRef.mockRejectedValueOnce(
		new Error(buildUnknownRequestedCommitMessage(unknownCommit), {
			cause: Object.assign(
				new Error(
					`Failed to checkout "${unknownCommit}" because commit ${unknownCommit} is not available locally. Do a git fetch to make the branch available locally.`,
				),
				{ name: 'CommitNotFetchedError', code: 'CommitNotFetchedError' },
			),
		}),
	)
	const response = await act({
		action: 'approve-publish',
		packageId: 'pkg-1',
		commit: unknownCommit,
	})
	expect(response?.status).toBe(400)
	expect(response?.data).toMatchObject({ ok: false })
	expect(response?.data.error).toContain('was not found in the package source')
	expect(response?.data.error).toContain(unknownCommit)
	expect(response?.data.error).not.toContain('restorable backup')
	expect(response?.data.error).not.toContain('source recovery')
})

const stampGateFailure = {
	kind: 'credentials' as const,
	ok: false,
	message:
		'Credential stamp publish gate (issue #3836 phase 1):\nPublish failed. src/index.ts uses |scope=package.',
}

function checkCommit(commit: string) {
	return checkAccountPackagePublishCommit({
		env,
		request: new Request('https://example.com/_serverFn/package', {
			method: 'POST',
		}),
		user,
		packageId: 'pkg-1',
		commit,
	})
}

test('approve-publish check shows the publish failures for a commit that cannot publish', async () => {
	mockModule.writablePackage = unlockedPackage
	mockModule.getEntitySourceById.mockResolvedValue(sourceRow(unknownCommit))
	mockModule.checkExternalRef.mockReset()
	mockModule.publishFromExternalRef.mockClear()
	mockModule.checkExternalRef.mockResolvedValueOnce({
		commit: fullCommit,
		ok: false,
		results: [
			{ kind: 'manifest', ok: true, message: 'Validated package.json.' },
			stampGateFailure,
		],
	})
	const response = await checkCommit(fullCommit.toUpperCase())
	expect(response.status).toBe(200)
	expect(response.data).toEqual({
		ok: true,
		commit: fullCommit,
		checksOk: false,
		failedChecks: [{ kind: 'credentials', message: stampGateFailure.message }],
	})
	expect(mockModule.checkExternalRef).toHaveBeenCalledWith({
		sourceId: 'source-1',
		userId: unlockedPackage.userId,
		commit: fullCommit,
		baseUrl: 'https://example.com',
	})
	// A preview never publishes.
	expect(mockModule.publishFromExternalRef).not.toHaveBeenCalled()
})

test('approve-publish check refuses a package the viewer cannot write', async () => {
	mockModule.writablePackage = null
	mockModule.checkExternalRef.mockReset()
	const response = await checkCommit(fullCommit)
	expect(response).toEqual({
		status: 404,
		data: { ok: false, error: 'Package not found.' },
	})
	expect(mockModule.checkExternalRef).not.toHaveBeenCalled()
})
