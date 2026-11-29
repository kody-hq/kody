import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'
import type * as PublishedCommitRefRepair from '#worker/repo/published-commit-ref-repair.ts'
import { adminPublishFinalizeResumeCapability } from './admin-publish-finalize-resume.ts'
import { adminPublishedCommitRefRepairCapability } from './admin-published-commit-ref-repair.ts'

const mocks = vi.hoisted(() => ({
	getSavedPackageByIdInAnyOrg: vi.fn(),
	getEntitySourceById: vi.fn(),
	resolveArtifactSourceHead: vi.fn(),
	resolveArtifactSourceKodyPublishedTip: vi.fn(),
	publishedPublishChecksAreCurrent: vi.fn(),
	listJobsForUser: vi.fn(),
	readPublishGitNoteFromArtifactsRepo: vi.fn(),
	publishFromExternalRef: vi.fn(),
	rebuildPublishedPackageArtifactsViaRepoSession: vi.fn(),
	countUnbuiltPublishedPackageArtifactTargets: vi.fn(),
	runPublishedCommitRefRepair:
		vi.fn<typeof PublishedCommitRefRepair.runPublishedCommitRefRepair>(),
}))

vi.mock(
	'#worker/repo/published-commit-ref-repair.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof PublishedCommitRefRepair>()),
		runPublishedCommitRefRepair: mocks.runPublishedCommitRefRepair,
	}),
)

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageByIdInAnyOrg: (...args: Array<unknown>) =>
		mocks.getSavedPackageByIdInAnyOrg(...args),
}))
vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		mocks.getEntitySourceById(...args),
}))
vi.mock('#worker/repo/artifacts.ts', () => ({
	kodyPublishedBranchName: 'kody-published',
	resolveArtifactSourceHead: (...args: Array<unknown>) =>
		mocks.resolveArtifactSourceHead(...args),
	resolveArtifactSourceKodyPublishedTip: (...args: Array<unknown>) =>
		mocks.resolveArtifactSourceKodyPublishedTip(...args),
}))
vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', () => ({
	publishedPublishChecksAreCurrent: (...args: Array<unknown>) =>
		mocks.publishedPublishChecksAreCurrent(...args),
}))
vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsForUser: (...args: Array<unknown>) =>
			mocks.listJobsForUser(...args),
	}),
}))
vi.mock('#worker/repo/publish-git-notes.ts', () => ({
	readPublishGitNoteFromArtifactsRepo: (...args: Array<unknown>) =>
		mocks.readPublishGitNoteFromArtifactsRepo(...args),
}))
vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: () => ({
		publishFromExternalRef: (...args: Array<unknown>) =>
			mocks.publishFromExternalRef(...args),
	}),
}))
vi.mock('#mcp/capabilities/repo/package-artifact-rebuild.ts', () => ({
	rebuildPublishedPackageArtifactsViaRepoSession: (...args: Array<unknown>) =>
		mocks.rebuildPublishedPackageArtifactsViaRepoSession(...args),
	countUnbuiltPublishedPackageArtifactTargets: (...args: Array<unknown>) =>
		mocks.countUnbuiltPublishedPackageArtifactTargets(...args),
}))

function createContext(roles: Array<string>) {
	return {
		env: { APP_DB: {} as D1Database } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored('actor-1'),
				username: 'actor',
				email: 'actor@example.com',
				displayName: 'Actor',
				roles,
			},
		}),
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	logAuditEventSpy.mockReturnValue(
		Effect.succeed({ persisted: false, failedSinks: [] }),
	)
	mocks.getSavedPackageByIdInAnyOrg.mockReturnValue(
		Effect.succeed({
			id: 'package-1',
			userId: 'owner-1',
			sourceId: 'source-1',
		}),
	)
	mocks.getEntitySourceById.mockReturnValue(
		Effect.succeed({
			id: 'source-1',
			user_id: 'owner-1',
			entity_kind: 'package',
			repo_id: 'repo-1',
			published_commit: 'commit-new',
		}),
	)
	mocks.resolveArtifactSourceHead.mockReturnValue(
		Effect.succeed({
			branch: 'main',
			commit: 'commit-new',
		}),
	)
	mocks.resolveArtifactSourceKodyPublishedTip.mockReturnValue(
		Effect.succeed(null),
	)
	mocks.publishedPublishChecksAreCurrent.mockReturnValue(Effect.succeed(false))
	mocks.listJobsForUser.mockReturnValue(
		Effect.succeed([
			{ source_id: 'source-1', record: { publishedCommit: 'commit-old' } },
			{ source_id: 'source-other', record: { publishedCommit: 'commit-x' } },
		]),
	)
	mocks.readPublishGitNoteFromArtifactsRepo.mockReturnValue(
		Effect.succeed({ found: false }),
	)
	mocks.countUnbuiltPublishedPackageArtifactTargets.mockReturnValue(
		Effect.succeed({
			targetCount: 3,
			unbuiltCount: 3,
		}),
	)
	mocks.publishFromExternalRef.mockResolvedValue({
		status: 'already_published',
		published_commit: 'commit-new',
		checks_rerun: true,
	})
	mocks.rebuildPublishedPackageArtifactsViaRepoSession.mockReturnValue(
		Effect.succeed({
			rebuiltTargetCount: 3,
		}),
	)
})

test('requires admin and defaults to a dry-run report of the interrupted publish', async () => {
	await expect(
		runCapabilityEffect(
			adminPublishFinalizeResumeCapability.handler(
				{ packageIds: ['package-1'] },
				createContext(['user']),
			),
		),
	).rejects.toThrow('lacks required role "admin"')

	await expect(
		runCapabilityEffect(
			adminPublishFinalizeResumeCapability.handler(
				{ packageIds: ['package-1'] },
				createContext(['admin']),
			),
		),
	).resolves.toEqual({
		dryRun: true,
		outcomes: [
			{
				packageId: 'package-1',
				ownerUserId: 'owner-1',
				sourceId: 'source-1',
				publishedCommit: 'commit-new',
				outcome: 'incomplete',
				sealed: false,
				staleJobCount: 1,
				publishNoteFound: false,
				unbuiltArtifactTargetCount: 3,
			},
		],
	})
	expect(mocks.publishFromExternalRef).not.toHaveBeenCalled()
	expect(
		mocks.rebuildPublishedPackageArtifactsViaRepoSession,
	).not.toHaveBeenCalled()
})

test('apply finishes the live commit and rebuilds its artifacts without moving the source', async () => {
	const result = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'], dryRun: false },
			createContext(['admin']),
		),
	)
	expect(result.outcomes[0]).toMatchObject({
		outcome: 'resumed',
		rebuiltTargetCount: 3,
	})
	expect(mocks.publishFromExternalRef).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-1',
			userId: 'owner-1',
			newCommit: 'commit-new',
			expectedHead: 'commit-new',
			allowForce: false,
			resumeFinalize: true,
		}),
	)
	expect(mocks.publishFromExternalRef.mock.calls[0]?.[0]).not.toHaveProperty(
		'branch',
	)
	expect(mocks.resolveArtifactSourceKodyPublishedTip).not.toHaveBeenCalled()
	expect(
		mocks.rebuildPublishedPackageArtifactsViaRepoSession,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-1',
			publishedCommit: 'commit-new',
		}),
	)
})

test('apply with maxTargets reports a partial rebuild so the caller can call again', async () => {
	mocks.rebuildPublishedPackageArtifactsViaRepoSession.mockReturnValueOnce(
		Effect.succeed({
			rebuiltTargetCount: 25,
			remainingTargetCount: 125,
		}),
	)
	const result = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'], dryRun: false, maxTargets: 25 },
			createContext(['admin']),
		),
	)
	expect(result.outcomes[0]).toMatchObject({
		outcome: 'partially_resumed',
		rebuiltTargetCount: 25,
		remainingTargetCount: 125,
	})
	expect(
		mocks.rebuildPublishedPackageArtifactsViaRepoSession,
	).toHaveBeenCalledWith(expect.objectContaining({ maxTargets: 25 }))
})

test('apply skips a package whose Artifacts HEAD and kody-published tip both differ from published_commit', async () => {
	mocks.resolveArtifactSourceHead.mockReturnValue(
		Effect.succeed({
			branch: 'main',
			commit: 'commit-newer',
		}),
	)
	mocks.resolveArtifactSourceKodyPublishedTip.mockReturnValue(
		Effect.succeed('commit-older'),
	)
	const result = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'], dryRun: false },
			createContext(['admin']),
		),
	)
	expect(result.outcomes[0]).toMatchObject({ outcome: 'skipped_head_differs' })
	expect(mocks.publishFromExternalRef).not.toHaveBeenCalled()
})

test('apply finishes a published-only codemod publish from the kody-published branch when HEAD drifted', async () => {
	mocks.resolveArtifactSourceHead.mockReturnValue(
		Effect.succeed({
			branch: 'main',
			commit: 'commit-owner-head',
		}),
	)
	mocks.resolveArtifactSourceKodyPublishedTip.mockReturnValue(
		Effect.succeed('commit-new'),
	)
	const result = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'], dryRun: false },
			createContext(['admin']),
		),
	)
	expect(result.outcomes[0]).toMatchObject({
		outcome: 'resumed',
		rebuiltTargetCount: 3,
	})
	expect(mocks.publishFromExternalRef).toHaveBeenCalledWith(
		expect.objectContaining({
			newCommit: 'commit-new',
			branch: 'kody-published',
			expectedHead: 'commit-new',
			resumeFinalize: true,
		}),
	)
	expect(
		mocks.rebuildPublishedPackageArtifactsViaRepoSession,
	).toHaveBeenCalledWith(
		expect.objectContaining({ publishedCommit: 'commit-new' }),
	)
})

test('dry-run reports complete only once sealed, jobs attributed, note attached, and artifacts built', async () => {
	mocks.publishedPublishChecksAreCurrent.mockReturnValue(Effect.succeed(true))
	mocks.listJobsForUser.mockReturnValue(
		Effect.succeed([
			{ source_id: 'source-1', record: { publishedCommit: 'commit-new' } },
		]),
	)
	mocks.readPublishGitNoteFromArtifactsRepo.mockReturnValue(
		Effect.succeed({ found: true }),
	)
	mocks.countUnbuiltPublishedPackageArtifactTargets.mockReturnValue(
		Effect.succeed({
			targetCount: 3,
			unbuiltCount: 1,
		}),
	)
	const incomplete = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'] },
			createContext(['admin']),
		),
	)
	expect(incomplete.outcomes[0]).toMatchObject({
		outcome: 'incomplete',
		unbuiltArtifactTargetCount: 1,
	})
	mocks.countUnbuiltPublishedPackageArtifactTargets.mockReturnValue(
		Effect.succeed({
			targetCount: 3,
			unbuiltCount: 0,
		}),
	)
	const result = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'] },
			createContext(['admin']),
		),
	)
	expect(result.outcomes[0]).toMatchObject({
		outcome: 'complete',
		sealed: true,
		staleJobCount: 0,
		publishNoteFound: true,
	})
})

test('apply on a sealed, attributed, noted commit only rebuilds artifacts and names failed checks otherwise', async () => {
	mocks.publishedPublishChecksAreCurrent.mockReturnValue(Effect.succeed(true))
	mocks.listJobsForUser.mockReturnValue(
		Effect.succeed([
			{ source_id: 'source-1', record: { publishedCommit: 'commit-new' } },
		]),
	)
	mocks.readPublishGitNoteFromArtifactsRepo.mockReturnValue(
		Effect.succeed({ found: true }),
	)
	const sealed = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'], dryRun: false },
			createContext(['admin']),
		),
	)
	expect(sealed.outcomes[0]).toMatchObject({
		outcome: 'resumed',
		rebuiltTargetCount: 3,
	})
	expect(mocks.publishFromExternalRef).not.toHaveBeenCalled()
	expect(
		mocks.rebuildPublishedPackageArtifactsViaRepoSession,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-1',
			publishedCommit: 'commit-new',
		}),
	)

	mocks.publishedPublishChecksAreCurrent.mockReturnValue(Effect.succeed(false))
	mocks.publishFromExternalRef.mockResolvedValue({
		status: 'checks_failed',
		failed_checks: [
			{ kind: 'typecheck', ok: true, message: 'ok' },
			{ kind: 'bundle', ok: false, message: 'ran out of CPU' },
		],
		manifest: null,
		run_id: 'attempt-1',
	})
	const failed = await runCapabilityEffect(
		adminPublishFinalizeResumeCapability.handler(
			{ packageIds: ['package-1'], dryRun: false },
			createContext(['admin']),
		),
	)
	expect(failed.outcomes[0]).toMatchObject({
		outcome: 'failed',
		error: 'Resume returned checks_failed: bundle: ran out of CPU',
	})
})

test('published commit repair waits for the artifact rebuild Effect', async () => {
	const userId = ownerIdFromStored('owner-1')
	const rebuild = vi.fn()
	mocks.rebuildPublishedPackageArtifactsViaRepoSession.mockReturnValue(
		Effect.sync(() => {
			rebuild()
			return { rebuiltTargetCount: 3 }
		}),
	)
	mocks.runPublishedCommitRefRepair.mockImplementation(({ rebuildArtifacts }) =>
		Effect.gen(function* () {
			yield* Effect.promise(() =>
				rebuildArtifacts({
					sourceId: 'source-1',
					userId,
					publishedCommit: 'commit-new',
				}),
			)
			expect(rebuild).toHaveBeenCalledOnce()
			return {
				dryRun: false,
				scannedPackages: 1,
				consistent: 0,
				repairable: 1,
				unrecoverable: 0,
				repaired: 1,
				failed: 0,
				skippedUnpublished: 0,
				skippedOwnerDeleting: 0,
				nextCursor: null,
				outcomes: [],
			}
		}),
	)

	const ctx = createContext(['admin'])
	await expect(
		Effect.runPromise(
			adminPublishedCommitRefRepairCapability.handler(
				{ packageIds: ['package-1'], dryRun: false },
				ctx,
			),
		),
	).resolves.toMatchObject({ repaired: 1 })
	expect(
		mocks.rebuildPublishedPackageArtifactsViaRepoSession,
	).toHaveBeenCalledWith({
		env: ctx.env,
		rpcSessionId: 'source-ref-repair-source-1',
		sourceId: 'source-1',
		userId,
		publishedCommit: 'commit-new',
		baseUrl: 'https://heykody.dev',
	})
})
