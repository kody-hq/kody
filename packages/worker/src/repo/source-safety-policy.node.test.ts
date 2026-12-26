import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type { EntitySourceRow } from './types.ts'

const artifactsMock = vi.hoisted(() => ({
	resolveExistingArtifactSourceRepo: vi.fn(),
	resolveArtifactDefaultBranchHead: vi.fn(),
}))

vi.mock('./artifacts.ts', () => ({
	resolveExistingArtifactSourceRepo: (...args: Array<unknown>) =>
		artifactsMock.resolveExistingArtifactSourceRepo(...args),
	resolveArtifactDefaultBranchHead: (...args: Array<unknown>) =>
		artifactsMock.resolveArtifactDefaultBranchHead(...args),
}))

const {
	assertPublishedPackageSourceRepoHead,
	assertRestorablePackageSourceSnapshot,
	buildPublishedCommitHeadMismatchCallerMessage,
	buildSourceRecoveryProblemMessage,
	destructiveOverwriteConfirmationField,
	isDestructiveOverwriteConfirmationMessage,
	isPrivateVisibilityChangeConfirmationMessage,
	isPublishedCommitHeadMismatchMessage,
	privateVisibilityChangeConfirmationField,
	assertPackagePrivateVisibilityChangeAllowed,
	assertPackageSourceOverwriteAllowed,
} = await import('./source-safety-policy.ts')
const {
	isArtifactsGitReadTimeoutMessage,
	isArtifactsOpaqueInternalRetryMessage,
	isArtifactsRepoLookupTimeoutMessage,
	isSourceRecoveryOpaqueInternalErrorMessage,
} = await import('./source-retry-messages.ts')

function packageSource(
	overrides: Partial<EntitySourceRow> = {},
): EntitySourceRow {
	return {
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'commit-1',
		indexed_commit: 'commit-1',
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-06-06T00:00:00.000Z',
		updated_at: '2026-06-06T00:00:00.000Z',
		...overrides,
	}
}

function createEnvWithSnapshot(files: Record<string, string> | null) {
	return {
		BUNDLE_ARTIFACTS_KV: {
			async get(_key: string, type?: 'text' | 'json') {
				if (type !== 'json' || files == null) return null
				return {
					version: 1,
					sourceId: 'source-1',
					repoId: 'repo-1',
					entityKind: 'package',
					entityId: 'package-1',
					publishedCommit: 'commit-1',
					manifestPath: 'package.json',
					sourceRoot: '/',
					files,
					createdAt: '2026-06-06T00:00:00.000Z',
				}
			},
		},
	} as unknown as Env
}

function createEnvWithRawSnapshot(snapshot: unknown) {
	return {
		BUNDLE_ARTIFACTS_KV: {
			async get(_key: string, type?: 'text' | 'json') {
				return type === 'json' ? snapshot : null
			},
		},
	} as unknown as Env
}

test('published commit HEAD mismatch messages are detected for caller-error classification', () => {
	const mismatch = buildSourceRecoveryProblemMessage({
		source: packageSource({
			published_commit: 'commit-published',
			repo_id: 'package-1',
		}),
		operation: 'repoOpenSession',
		reason:
			'artifact source repo "package-1" default branch HEAD "commit-unpublished" does not match published commit "commit-published"',
	})
	expect(isPublishedCommitHeadMismatchMessage(mismatch)).toBe(true)
	expect(
		isPublishedCommitHeadMismatchMessage(
			buildSourceRecoveryProblemMessage({
				source: packageSource(),
				operation: 'repoOpenSession',
				reason: 'artifact source repo "package-1" was not found',
			}),
		),
	).toBe(false)
	expect(buildPublishedCommitHeadMismatchCallerMessage(mismatch)).toContain(
		'packagePublishExternalPush',
	)
})

test('Artifacts repo-lookup timeouts are distinct from git HEAD read timeouts', async () => {
	const timeout = new Error('The operation timed out.')
	timeout.name = 'TimeoutError'
	artifactsMock.resolveExistingArtifactSourceRepo.mockReset()
	artifactsMock.resolveArtifactDefaultBranchHead.mockReset()
	artifactsMock.resolveExistingArtifactSourceRepo.mockRejectedValue(timeout)

	const lookupRejected = await assertPublishedPackageSourceRepoHead({
		env: {} as Env,
		source: packageSource(),
		operation: 'packageGetGitRemote',
	}).then(
		() => null,
		(error: unknown) => error,
	)
	expect(lookupRejected).toBeInstanceOf(Error)
	const lookupError = lookupRejected as Error
	expect(isArtifactsRepoLookupTimeoutMessage(lookupError.message)).toBe(true)
	expect(lookupError.message).not.toContain('git remote')
	expect(lookupError.message).not.toContain('packageSave')
	expect(lookupError.cause).toBe(timeout)

	artifactsMock.resolveExistingArtifactSourceRepo.mockResolvedValue({
		info: vi.fn(),
		createToken: vi.fn(),
	})
	artifactsMock.resolveArtifactDefaultBranchHead.mockRejectedValue(timeout)
	const gitRejected = await assertPublishedPackageSourceRepoHead({
		env: {} as Env,
		source: packageSource(),
		operation: 'packageGetGitRemote',
	}).then(
		() => null,
		(error: unknown) => error,
	)
	expect(gitRejected).toBeInstanceOf(Error)
	const gitError = gitRejected as Error
	expect(isArtifactsGitReadTimeoutMessage(gitError.message)).toBe(true)
	expect(gitError.message).toContain('packageSave')
	expect(isArtifactsRepoLookupTimeoutMessage(gitError.message)).toBe(false)
	expect(gitError.cause).toBe(timeout)
})

test('opaque Cloudflare Artifacts internals become retry messages, not source-recovery wraps', async () => {
	const opaque = new Error('An internal error occurred.')
	artifactsMock.resolveExistingArtifactSourceRepo.mockReset()
	artifactsMock.resolveArtifactDefaultBranchHead.mockReset()
	artifactsMock.resolveExistingArtifactSourceRepo.mockResolvedValue({
		info: vi.fn(),
		createToken: vi.fn(),
	})
	artifactsMock.resolveArtifactDefaultBranchHead.mockRejectedValue(opaque)

	const rejected = await assertPublishedPackageSourceRepoHead({
		env: {} as Env,
		source: packageSource({
			id: '3b0c33c6-20b2-447f-98b1-fd165f8fabfe',
			published_commit: '90b7cf67f0d3e29ea49eeccbf0710915cb6f9527',
		}),
		operation: 'packageGetGitRemote',
	}).then(
		() => null,
		(error: unknown) => error,
	)
	expect(rejected).toBeInstanceOf(Error)
	const error = rejected as Error
	expect(isArtifactsOpaqueInternalRetryMessage(error.message)).toBe(true)
	expect(error.message).toContain('Retry the call.')
	expect(error.message).toContain('An internal error occurred.')
	expect(error.message).not.toContain(
		'stopped by the production package source safety policy',
	)
	expect(error.cause).toBe(opaque)

	const nativeArtifactsError = {
		name: 'ArtifactsError',
		code: 'INTERNAL_ERROR',
		message: 'An unexpected internal error occurred.',
	}
	artifactsMock.resolveExistingArtifactSourceRepo.mockRejectedValue(
		nativeArtifactsError,
	)
	const nativeRejected = await assertPublishedPackageSourceRepoHead({
		env: {} as Env,
		source: packageSource(),
		operation: 'packageGetGitRemote',
	}).then(
		() => null,
		(error: unknown) => error,
	)
	expect(nativeRejected).toBeInstanceOf(Error)
	const nativeError = nativeRejected as Error
	expect(isArtifactsOpaqueInternalRetryMessage(nativeError.message)).toBe(true)
	expect(nativeError.message).toContain(
		'An unexpected internal error occurred.',
	)
	expect(nativeError.message).not.toContain(
		'stopped by the production package source safety policy',
	)
	expect(nativeError.cause).toBe(nativeArtifactsError)

	const wrap = buildSourceRecoveryProblemMessage({
		source: packageSource(),
		operation: 'packageGetGitRemote',
		reason: 'An internal error occurred.',
	})
	expect(isSourceRecoveryOpaqueInternalErrorMessage(wrap)).toBe(true)
	expect(
		isSourceRecoveryOpaqueInternalErrorMessage(
			buildSourceRecoveryProblemMessage({
				source: packageSource(),
				operation: 'packageGetGitRemote',
				reason: 'no published source snapshot was found',
			}),
		),
	).toBe(false)
})

test('package source overwrite and private-visibility changes require explicit confirmation', async () => {
	const overwriteMessage = await assertPackageSourceOverwriteAllowed({
		env: createEnvWithSnapshot({ 'package.json': '{}' }),
		userId: ownerIdFromStored('user-1'),
		source: packageSource(),
		operation: 'packageSave',
	}).then(
		() => '',
		(error: Error) => error.message,
	)
	expect(overwriteMessage).toContain(destructiveOverwriteConfirmationField)
	expect(isDestructiveOverwriteConfirmationMessage(overwriteMessage)).toBe(true)
	expect(
		isDestructiveOverwriteConfirmationMessage(
			'packageSave stopped by the production package source safety policy.',
		),
	).toBe(false)

	let visibilityMessage = ''
	try {
		assertPackagePrivateVisibilityChangeAllowed({
			beforeContent: '{"name":"@x/y","private":true}',
			afterContent: '{"name":"@x/y","private":false}',
			isNewPackage: false,
			operation: 'packageSave',
		})
	} catch (error) {
		visibilityMessage = (error as Error).message
	}
	expect(visibilityMessage).toContain(privateVisibilityChangeConfirmationField)
	expect(isPrivateVisibilityChangeConfirmationMessage(visibilityMessage)).toBe(
		true,
	)
	expect(
		isPrivateVisibilityChangeConfirmationMessage(
			'packageSave would overwrite existing package source "source-1".',
		),
	).toBe(false)

	expect(() =>
		assertPackagePrivateVisibilityChangeAllowed({
			beforeContent: '{"name":"@x/y","private":true}',
			afterContent: '{"name":"@x/y"}',
			isNewPackage: false,
			operation: 'packageSave',
		}),
	).not.toThrow()
})

test('restorable package source snapshot verification rejects corrupt snapshots and accepts manifest-bearing backups', async () => {
	const assertRestorable = (env: Env, operation: string) =>
		assertRestorablePackageSourceSnapshot({
			env,
			userId: ownerIdFromStored('user-1'),
			source: packageSource(),
			operation,
		})
	const forcePublish = 'packagePublishExternalPush force publish'
	const rejected: Array<[Env, string]> = [
		[
			createEnvWithSnapshot(null),
			'Stop and report this source recovery problem',
		],
		[
			createEnvWithSnapshot({ 'src/index.ts': 'export {}' }),
			'missing manifest "package.json"',
		],
		[
			createEnvWithRawSnapshot({
				version: 1,
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
				files: null,
			}),
			'the published source snapshot is missing or malformed',
		],
	]
	for (const [env, message] of rejected) {
		await expect(assertRestorable(env, forcePublish)).rejects.toThrow(message)
	}

	await expect(
		assertRestorable(
			createEnvWithSnapshot({
				'package.json': '{"name":"@user/demo"}',
				'src/index.ts': 'export {}',
			}),
			'packageGetGitRemote write access',
		),
	).resolves.toEqual({
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
		fileCount: 2,
	})
})

test('local mock_commit_ placeholder sources self-heal when the artifact repo has no HEAD or snapshot, while production stays strict', async () => {
	const mockSource = packageSource({
		published_commit: 'mock_commit_00000000-0000-0000-0000-000000000001',
	})
	const repo = {
		info: vi.fn(async () => ({
			remote: 'http://127.0.0.1:41234/git/packages/repo-1.git',
			defaultBranch: 'main',
		})),
		createToken: vi.fn(async () => ({
			plaintext: 'tok-local',
			expiresAt: '2026-06-06T01:00:00.000Z',
		})),
	}
	artifactsMock.resolveExistingArtifactSourceRepo.mockReset()
	artifactsMock.resolveArtifactDefaultBranchHead.mockReset()
	artifactsMock.resolveExistingArtifactSourceRepo.mockResolvedValue(repo)
	artifactsMock.resolveArtifactDefaultBranchHead.mockResolvedValue(null)

	const localMockEnv = {
		...createEnvWithSnapshot(null),
		CLOUDFLARE_API_SOURCE_SNAPSHOTS: 'true',
	} as unknown as Env
	const prodEnv = createEnvWithSnapshot(null)

	// Local mock dev with an empty bare repo and mock_commit_ placeholder self-heals on packageGetGitRemote.
	await expect(
		assertPublishedPackageSourceRepoHead({
			env: localMockEnv,
			source: mockSource,
			operation: 'packageGetGitRemote',
		}),
	).resolves.toMatchObject({
		sourceId: mockSource.id,
		publishedCommit: mockSource.published_commit,
		commit: mockSource.published_commit,
		defaultBranch: 'main',
		remote: 'http://127.0.0.1:41234/git/packages/repo-1.git',
	})

	// Missing backup snapshot is also allowed for local mock_commit_ placeholders so write access can push and heal.
	await expect(
		assertRestorablePackageSourceSnapshot({
			env: localMockEnv,
			userId: ownerIdFromStored('user-1'),
			source: mockSource,
			operation: 'packageGetGitRemote write access',
		}),
	).resolves.toEqual({
		sourceId: mockSource.id,
		publishedCommit: mockSource.published_commit,
		fileCount: 0,
	})

	// Production (without CLOUDFLARE_API_SOURCE_SNAPSHOTS=true) never bypasses source safety, even for a mock_commit_ string.
	await expect(
		assertPublishedPackageSourceRepoHead({
			env: prodEnv,
			source: mockSource,
			operation: 'packageGetGitRemote',
		}),
	).rejects.toThrow('default branch has no HEAD')
	await expect(
		assertRestorablePackageSourceSnapshot({
			env: prodEnv,
			userId: ownerIdFromStored('user-1'),
			source: mockSource,
			operation: 'packageGetGitRemote write access',
		}),
	).rejects.toThrow('no published source snapshot was found')

	// Operations requiring an exact published commit HEAD (like repoOpenSession) still fail closed.
	await expect(
		assertPublishedPackageSourceRepoHead({
			env: localMockEnv,
			source: mockSource,
			operation: 'repoOpenSession',
			requirePublishedCommitHead: true,
		}),
	).rejects.toThrow('default branch has no HEAD')

	// Real published commits still fail closed when the artifact repo has no HEAD, even in local mock mode.
	await expect(
		assertPublishedPackageSourceRepoHead({
			env: localMockEnv,
			source: packageSource({ published_commit: 'abc123def456' }),
			operation: 'packageGetGitRemote',
		}),
	).rejects.toThrow('default branch has no HEAD')
})
