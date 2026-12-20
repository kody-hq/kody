import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	allowReplicaReads,
	beginD1ReplicaReads,
	installD1ReplicaReads,
	refreshD1ReplicaReadRollout,
	renderWithReplicaReads,
} from '#worker/d1-replica-reads.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { fakeReplicatedD1 } from '#worker/test-support/replicated-d1.ts'
import type { PackageMergeRequestResult } from '#worker/repo/package-merge-result.ts'
import { isMcpCallerError } from '#worker/errors/caller-error.ts'
import type * as Authorize from '#worker/authorization/authorize.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { AuthorizationUnavailableError } from '#worker/authorization/authorization-unavailable.ts'
import { toApiError } from '#worker/open-api/errors.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import type * as MergeRequestsRepo from '#worker/package-capabilities/merge-requests-repo.ts'
import type * as CommunityRepo from '#worker/community/repo.ts'
import type * as CommunityService from '#worker/community/service.ts'
import type * as PackageRepo from '#worker/package-registry/repo.ts'
import type * as RequestContext from '#worker/request-context/request-context.ts'
import { applySavedPackageForkListingAncestry } from '#worker/community/fork-listing-relation.ts'

const mockModule = vi.hoisted(() => {
	const noticePromises: Array<Promise<unknown>> = []
	const request = {
		id: 'mr-1',
		packageId: 'package-1',
		ownerUserId: 'owner-1',
		branch: 'agent/change',
		baseCommit: 'base-1',
		headCommit: 'head-1',
		absorbedUpstreamCommit: null,
		title: 'Change',
		description: '',
		requestedByUserId: 'opener-1',
		codemodId: null,
		status: 'open' as const,
		rejectReason: null,
		resolvedByUserId: null,
		mergedCommit: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		resolvedAt: null,
	}
	const savedPackage = {
		id: 'package-1',
		userId: 'owner-1',
		name: '@owner/package',
		kodyId: 'package',
		sourceId: 'source-1',
		lockedAt: null as string | null,
	}
	const ownerRecipients: Array<{ userId: string; email: string }> = []
	const mergePackageRequest = vi.fn(
		async (_input?: {
			enforceAppCapabilities?: false
		}): Promise<PackageMergeRequestResult> => ({
			status: 'merged',
			merged_commit: 'merge-1',
			published_commit: 'merge-1',
		}),
	)
	return {
		request,
		savedPackage,
		noticePromises,
		ownerRecipients,
		mergePackageRequest,
		ownerMembership: false,
		authorize: vi.fn(async (_ctx: unknown, _permission: unknown) => undefined),
		packageResource: vi.fn(() => ({})),
		buildMcpUserContextFromGrantProps: vi.fn(
			async (_env: unknown, input: { userId: string }) => ({
				user: {
					userId: input.userId,
					displayName: input.userId === 'opener-1' ? 'Agent Author' : 'Owner',
					username: input.userId === 'opener-1' ? 'agent-author' : 'owner',
				},
			}),
		),
		loadOrgBindingForOrg: vi.fn(async () => ({})),
		deriveRequestContext: vi.fn(() => ({})),
		getSavedPackageById: vi.fn(async () => savedPackage),
		getEntitySourceById: vi.fn(async () => ({
			id: 'source-1',
			repo_id: 'repo-1',
			published_commit: null as string | null,
		})),
		getCommunityForkByForkedPackageId: vi.fn(
			async (): Promise<{ listingId: string | null } | null> => null,
		),
		getCommunityListingById: vi.fn(
			async (): Promise<{ pinnedCommit: string } | null> => null,
		),
		checkSourceRepoCommitAncestry: vi.fn(async () => ({ isAncestor: false })),
		listingPinIsAncestorOfForkTip: vi.fn(
			async (_input: {
				listingPinnedCommit: string
				forkTip: string
			}): Promise<boolean | null> => false,
		),
		absorbCommunityForkUpstream: vi.fn(
			async (
				_input: Parameters<
					typeof CommunityService.absorbCommunityForkUpstream
				>[0],
			) => {},
		),
		resolveArtifactSourceRepo: vi.fn(async () => ({
			info: async () => ({
				remote: 'https://artifacts.test/repo',
				defaultBranch: 'main',
			}),
			createToken: async () => ({ plaintext: 'read-token' }),
		})),
		resolveArtifactDefaultBranchHead: vi.fn(async () => ({
			commit: 'base-1',
			defaultBranch: 'main',
		})),
		listArtifactServerRefs: vi.fn(async () => [
			{ ref: 'refs/heads/agent/change', oid: 'head-1' },
		]),
		deleteMergeRequestBranch: vi.fn(async () => undefined),
		repoSessionRpc: vi.fn(() => ({
			mergePackageRequest,
			deleteMergeRequestBranch: mockModule.deleteMergeRequestBranch,
		})),
		getPackageMergeRequest: vi.fn<
			typeof MergeRequestsRepo.getPackageMergeRequest
		>(async () => request),
		getPackageMergeRequestForOwner: vi.fn<
			typeof MergeRequestsRepo.getPackageMergeRequestForOwner
		>(async () => request),
		getOpenPackageMergeRequestForBranch: vi.fn(async () => null),
		insertPackageMergeRequest: vi.fn<
			typeof MergeRequestsRepo.insertPackageMergeRequest
		>(async () => request),
		listPackageMergeRequests: vi.fn(async () => [request]),
		refreshPackageMergeRequestHead: vi.fn<
			typeof import('#worker/package-capabilities/merge-requests-repo.ts').refreshPackageMergeRequestHead
		>(async () => true),
		resolvePackageMergeRequest: vi.fn(async (..._args: Array<unknown>) => true),
		updatePackageMergeRequestDraft: vi.fn(async () => true),
		updatePackageCodemodRunItem: vi.fn(async () => undefined),
		decidePackagePushRef: vi.fn(() => null),
		getAppBaseUrl: vi.fn(() => 'https://kody.test'),
		loadOrgOwnerRecipientEmails: vi.fn(async () => ownerRecipients),
		loadOrgSlug: vi.fn(async () => 'owner'),
		resolveTransactionalEmailConfig: vi.fn(
			(): { fromEmail: string } | null => null,
		),
		sendGatedTransactionalEmail: vi.fn(async (..._args: Array<unknown>) => ({
			ok: true,
		})),
		waitUntil: vi.fn((promise: Promise<unknown>) => {
			noticePromises.push(promise)
		}),
		captureException: vi.fn(() => undefined),
	}
})

const callMock = (mock: unknown, args: Array<unknown>) =>
	(mock as (...values: Array<unknown>) => unknown)(...args)

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<object>()),
	waitUntil: (...args: Array<unknown>) => callMock(mockModule.waitUntil, args),
}))
vi.mock('@sentry/cloudflare', async (importOriginal) => ({
	...(await importOriginal<object>()),
	captureException: (...args: Array<unknown>) =>
		callMock(mockModule.captureException, args),
}))
vi.mock('#worker/email/sender-config.ts', () => ({
	resolveTransactionalEmailConfig: (...args: Array<unknown>) =>
		callMock(mockModule.resolveTransactionalEmailConfig, args),
}))
vi.mock('#worker/app-base-url.ts', () => ({
	getAppBaseUrl: (...args: Array<unknown>) =>
		callMock(mockModule.getAppBaseUrl, args),
}))
vi.mock('#worker/mcp-auth-user-context.ts', () => ({
	buildMcpUserContextFromGrantProps: (...args: Array<unknown>) =>
		callMock(mockModule.buildMcpUserContextFromGrantProps, args),
}))
vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => ({
	...(await importOriginal<typeof Authorize>()),
	authorize: (...args: Array<unknown>) => callMock(mockModule.authorize, args),
	packageResource: (...args: Array<unknown>) =>
		callMock(mockModule.packageResource, args),
}))
vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForOrg: (...args: Array<unknown>) =>
		callMock(mockModule.loadOrgBindingForOrg, args),
}))
vi.mock(
	'#worker/request-context/request-context.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof RequestContext>()
		return {
			...actual,
			deriveRequestContext: (
				input: Parameters<typeof actual.deriveRequestContext>[0],
			) =>
				input.source.kind === 'session'
					? mockModule.deriveRequestContext()
					: actual.deriveRequestContext(input),
		}
	},
)
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		callMock(mockModule.getSavedPackageById, args),
}))
vi.mock('#worker/package-registry/package-owner.ts', () => ({
	resolvePackageOwnerContext: async () => ({
		ownerUserId: 'owner-1',
		actorUserId: 'owner-1',
		ownerScope: 'owner',
	}),
}))
vi.mock('#mcp/capabilities/repo/authorize-repo-session-package.ts', () => ({
	authorizeRepoSessionPackageWrite: async () => ({ entity_id: 'package-1' }),
}))
vi.mock('#worker/package-codemods/ledger.ts', () => ({
	updatePackageCodemodRunItem: (...args: Array<unknown>) =>
		callMock(mockModule.updatePackageCodemodRunItem, args),
}))
vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		callMock(mockModule.getEntitySourceById, args),
}))
vi.mock('#worker/community/repo.ts', async (importOriginal) => ({
	...(await importOriginal<typeof CommunityRepo>()),
	getCommunityForkByForkedPackageId: (...args: Array<unknown>) =>
		callMock(mockModule.getCommunityForkByForkedPackageId, args),
	getCommunityListingById: (...args: Array<unknown>) =>
		callMock(mockModule.getCommunityListingById, args),
}))
vi.mock('#worker/community/service.ts', async (importOriginal) => ({
	validateCommunityForkPublishAbsorb: (
		await importOriginal<typeof CommunityService>()
	).validateCommunityForkPublishAbsorb,
	absorbCommunityForkUpstream: (...args: Array<unknown>) =>
		callMock(mockModule.absorbCommunityForkUpstream, args),
}))
vi.mock('#worker/community/fork-listing-ancestry.ts', () => ({
	listingPinIsAncestorOfForkTip: (...args: Array<unknown>) =>
		callMock(mockModule.listingPinIsAncestorOfForkTip, args),
}))
vi.mock('#worker/repo/commit-ancestry.ts', () => ({
	checkSourceRepoCommitAncestry: (...args: Array<unknown>) =>
		callMock(mockModule.checkSourceRepoCommitAncestry, args),
}))
vi.mock('#worker/repo/artifacts.ts', () => ({
	listArtifactServerRefs: (...args: Array<unknown>) =>
		callMock(mockModule.listArtifactServerRefs, args),
	resolveArtifactDefaultBranchHead: (...args: Array<unknown>) =>
		callMock(mockModule.resolveArtifactDefaultBranchHead, args),
	resolveArtifactSourceRepo: (...args: Array<unknown>) =>
		callMock(mockModule.resolveArtifactSourceRepo, args),
}))
vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: (...args: Array<unknown>) =>
		callMock(mockModule.repoSessionRpc, args),
}))
vi.mock('#worker/package-capabilities/merge-requests-repo.ts', () => ({
	KODY_PACKAGE_MIGRATION_ACTOR_ID: 'kody',
	getPackageMergeRequest: (...args: Array<unknown>) =>
		callMock(mockModule.getPackageMergeRequest, args),
	getPackageMergeRequestForOwner: (...args: Array<unknown>) =>
		callMock(mockModule.getPackageMergeRequestForOwner, args),
	getOpenPackageMergeRequestForBranch: (...args: Array<unknown>) =>
		callMock(mockModule.getOpenPackageMergeRequestForBranch, args),
	insertPackageMergeRequest: (...args: Array<unknown>) =>
		callMock(mockModule.insertPackageMergeRequest, args),
	listPackageMergeRequests: (...args: Array<unknown>) =>
		callMock(mockModule.listPackageMergeRequests, args),
	refreshPackageMergeRequestHead: (...args: Array<unknown>) =>
		callMock(mockModule.refreshPackageMergeRequestHead, args),
	resolvePackageMergeRequest: (...args: Array<unknown>) =>
		callMock(mockModule.resolvePackageMergeRequest, args),
	updatePackageMergeRequestDraft: (...args: Array<unknown>) =>
		callMock(mockModule.updatePackageMergeRequestDraft, args),
}))
vi.mock('#worker/repo/package-push-ref-policy.ts', () => ({
	decidePackagePushRef: (...args: Array<unknown>) =>
		callMock(mockModule.decidePackagePushRef, args),
}))
vi.mock('#worker/email/transactional-send-policy.ts', () => ({
	sendGatedTransactionalEmail: (...args: Array<unknown>) =>
		callMock(mockModule.sendGatedTransactionalEmail, args),
}))
vi.mock('#worker/orgs/owner-emails.ts', () => ({
	loadOrgOwnerRecipientEmails: (...args: Array<unknown>) =>
		callMock(mockModule.loadOrgOwnerRecipientEmails, args),
	loadOrgSlug: (...args: Array<unknown>) =>
		callMock(mockModule.loadOrgSlug, args),
}))

const {
	isPackageMergeRequestNotFound,
	getPackageMergeRequestForPackage,
	listPackageMergeRequestsForPackage,
	listPackageMergeRequestsForReview,
	mergePackageMergeRequest,
	openPackageMergeRequest,
	rejectPackageMergeRequest,
	updatePackageMergeRequest,
} = await import('#worker/package-capabilities/package-merge-requests.ts')

const denied = () =>
	new AuthorizationError({
		code: 'missing_permission',
		permission: 'package:read',
		orgId: null,
		resource: null,
		message: 'denied',
	})

function testEnv(codemodHead = 'head-1') {
	const APP_DB = {
		prepare(query: string) {
			return {
				bind(...values: Array<unknown>) {
					return {
						async first() {
							if (query.includes('FROM users')) {
								return {
									display_name: 'Owner',
									username: 'owner',
									email: 'owner@example.com',
								}
							}
							if (query.includes('FROM package_codemod_run_items AS items')) {
								return values[1] === codemodHead
									? { id: 'item-1', revert_of_run_id: null, found: 1 }
									: null
							}
							if (
								query.includes('FROM org_memberships') &&
								mockModule.ownerMembership
							) {
								return { owner: true }
							}
							return null
						},
					}
				},
			}
		},
	}
	return { APP_DB } as unknown as Env
}

beforeEach(() => {
	vi.clearAllMocks()
	mockModule.savedPackage.lockedAt = null
	mockModule.savedPackage.userId = 'owner-1'
	mockModule.ownerMembership = false
	mockModule.authorize.mockResolvedValue(undefined)
	mockModule.getPackageMergeRequestForOwner.mockResolvedValue(
		mockModule.request,
	)
	mockModule.getPackageMergeRequest.mockResolvedValue(mockModule.request)
	mockModule.refreshPackageMergeRequestHead.mockResolvedValue(true)
	mockModule.resolveArtifactDefaultBranchHead.mockResolvedValue({
		commit: 'base-1',
		defaultBranch: 'main',
	})
	mockModule.listArtifactServerRefs.mockResolvedValue([
		{ ref: 'refs/heads/agent/change', oid: 'head-1' },
	])
	mockModule.mergePackageRequest.mockResolvedValue({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	})
	mockModule.noticePromises.length = 0
	mockModule.ownerRecipients.length = 0
	mockModule.loadOrgOwnerRecipientEmails.mockResolvedValue(
		mockModule.ownerRecipients,
	)
	mockModule.resolveTransactionalEmailConfig.mockReturnValue(null)
	mockModule.sendGatedTransactionalEmail.mockResolvedValue({ ok: true })
	mockModule.waitUntil.mockClear()
	mockModule.captureException.mockClear()
})

test('opening a request requires package:write while merging requires package:publish', async () => {
	const env = testEnv()
	mockModule.authorize.mockImplementation(async (_ctx, permission) => {
		if (permission === 'package:write') throw denied()
	})
	await expect(
		openPackageMergeRequest({
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'opener-1',
			branch: 'agent/change',
			title: 'Change',
		}),
	).rejects.toMatchObject({ code: 'permission_denied' })

	mockModule.authorize.mockImplementation(async (_ctx, permission) => {
		if (permission === 'package:publish') throw denied()
	})
	await expect(
		mergePackageMergeRequest({
			env,
			packageId: 'package-1',
			requestId: 'mr-1',
			ownerUserId: 'owner-1',
			mergerUserId: 'person-1',
			via: 'agent',
			expectedHeadCommit: 'head-1',
			expectedBaseCommit: 'base-1',
		}),
	).rejects.toMatchObject({ code: 'permission_denied' })
})

test('only the opener or package owner may update a request', async () => {
	const env = testEnv()
	await expect(
		updatePackageMergeRequest({
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'opener-1',
			requestId: 'mr-1',
			title: 'Updated by opener',
			description: '',
		}),
	).resolves.toEqual(mockModule.request)
	await expect(
		updatePackageMergeRequest({
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'owner-1',
			requestId: 'mr-1',
			title: 'Updated by owner',
			description: '',
		}),
	).resolves.toEqual(mockModule.request)
	await expect(
		updatePackageMergeRequest({
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'other-person',
			requestId: 'mr-1',
			title: 'Unauthorized edit',
			description: '',
		}),
	).rejects.toMatchObject({ code: 'permission_denied' })
})

test('merge request lookup is scoped to the requested package', async () => {
	await expect(
		mergePackageMergeRequest({
			env: testEnv(),
			packageId: 'another-package',
			requestId: 'mr-1',
			ownerUserId: 'owner-1',
			mergerUserId: 'owner-1',
			via: 'website',
			expectedHeadCommit: 'head-1',
			expectedBaseCommit: 'base-1',
		}),
	).rejects.toMatchObject({ code: 'not_found' })
	expect(mockModule.mergePackageRequest).not.toHaveBeenCalled()
})

test('live request does not close while its hidden merge ref exists', async () => {
	mockModule.listArtifactServerRefs.mockResolvedValue([
		{ ref: 'refs/heads/main', oid: 'base-1' },
		{ ref: 'refs/heads/kody/merge/mr-1', oid: 'base-1' },
	])

	const result = await getPackageMergeRequestForPackage({
		env: testEnv(),
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'owner-1',
		requestId: 'mr-1',
	})

	expect(mockModule.resolveArtifactDefaultBranchHead).toHaveBeenCalledTimes(1)
	expect(result.status).toBe('open')
	expect(mockModule.resolvePackageMergeRequest).not.toHaveBeenCalled()
	expect(mockModule.refreshPackageMergeRequestHead).not.toHaveBeenCalled()
})

test.each([
	{ view: 'list', head: 'head-1', base: 'base-2', moved: false },
	{ view: 'detail', head: 'head-1', base: 'base-2', moved: false },
	{ view: 'list', head: 'head-2', base: 'base-2', moved: true },
	{ view: 'detail', head: 'head-2', base: 'base-2', moved: true },
	{
		view: 'detail',
		head: 'head-1',
		base: 'base-2',
		moved: true,
		rereadHead: 'head-2',
	},
])(
	'the $view GET stays on the replica unless the head differs (live: $head, reread override: $rereadHead)',
	async ({ view, head, base, moved, rereadHead }) => {
		const { refreshPackageMergeRequestHead } = await vi.importActual<
			typeof import('#worker/package-capabilities/merge-requests-repo.ts')
		>('#worker/package-capabilities/merge-requests-repo.ts')
		const { db, served } = fakeReplicatedD1({
			enabled: 1,
			rollout_percent: null,
		})
		const env = { APP_DB: db } as Env
		installD1ReplicaReads(env)
		await refreshD1ReplicaReadRollout(env)
		served.length = 0
		mockModule.listArtifactServerRefs.mockResolvedValue([
			{ ref: 'refs/heads/agent/change', oid: head },
		])
		if (rereadHead) {
			mockModule.getPackageMergeRequest
				.mockResolvedValueOnce(mockModule.request)
				.mockResolvedValue({ ...mockModule.request, headCommit: rereadHead })
		}
		if (moved) consoleWarn.mockImplementation(() => {})
		mockModule.resolveArtifactDefaultBranchHead.mockResolvedValue({
			commit: base,
			defaultBranch: 'main',
		})
		mockModule.authorize.mockImplementation(async () => {
			await env.APP_DB.prepare('SELECT role').first()
		})
		const request = new Request('https://kody.test/_serverFn/review')
		const input = {
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'owner-1',
			requestId: 'mr-1',
		}
		mockModule.refreshPackageMergeRequestHead.mockImplementation(
			async (db, update) => {
				const refreshed = await refreshPackageMergeRequestHead(db, update)
				mockModule.getPackageMergeRequest.mockResolvedValue({
					...mockModule.request,
					headCommit: update.headCommit,
				})
				return refreshed
			},
		)
		const response = await runWithRequestContext(request, async () => {
			beginD1ReplicaReads(request, env, 'server-function')
			allowReplicaReads(request)
			return renderWithReplicaReads(request, async () => {
				const result =
					view === 'list'
						? (await listPackageMergeRequestsForPackage(input))[0]
						: await getPackageMergeRequestForPackage(input)
				return Response.json(result)
			})
		})
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({
			headCommit: head,
			baseCommit: 'base-1',
			...(view === 'detail' ? { current_base_commit: base } : {}),
		})
		expect(mockModule.resolvePackageMergeRequest).not.toHaveBeenCalled()
		if (moved) {
			expect(mockModule.refreshPackageMergeRequestHead).toHaveBeenCalledTimes(2)
			expect(
				mockModule.refreshPackageMergeRequestHead,
			).toHaveBeenLastCalledWith(env.APP_DB, {
				id: 'mr-1',
				packageId: 'package-1',
				ownerUserId: 'owner-1',
				headCommit: head,
			})
			expect(served).toEqual([
				'replica:SELECT role',
				'primary:SELECT role',
				expect.stringMatching(/^primary:UPDATE package_merge_requests/),
			])
			expect(consoleWarn).toHaveBeenCalledWith(
				expect.stringContaining(
					'GET /_serverFn/review wrote (UPDATE package_merge_requests',
				),
			)
		} else {
			expect(mockModule.refreshPackageMergeRequestHead).not.toHaveBeenCalled()
			expect(served).toEqual(['replica:SELECT role'])
			expect(consoleWarn).not.toHaveBeenCalled()
		}
	},
)

test.each([true, false])(
	'overview shares the current base and refs across open requests (branches visible: %s)',
	async (includeBranches) => {
		const second = { ...mockModule.request, id: 'mr-2', branch: 'agent/second' }
		mockModule.listPackageMergeRequests.mockResolvedValueOnce([
			mockModule.request,
			second,
		])
		mockModule.getPackageMergeRequest.mockResolvedValueOnce(mockModule.request)
		mockModule.getPackageMergeRequest.mockResolvedValueOnce(second)
		mockModule.listArtifactServerRefs.mockResolvedValueOnce([
			{ ref: 'refs/heads/main', oid: 'base-2' },
			{ ref: 'refs/heads/agent/change', oid: 'head-1' },
			{ ref: 'refs/heads/agent/second', oid: 'head-1' },
		])
		const review = await listPackageMergeRequestsForReview(
			{
				env: testEnv(),
				ownerUserId: 'owner-1',
				packageId: 'package-1',
				actorUserId: 'owner-1',
			},
			includeBranches,
		)
		expect(review.currentBaseCommit).toBe('base-2')
		expect(review.requests).toMatchObject([
			{ id: 'mr-1', baseCommit: 'base-1', headCommit: 'head-1' },
			{ id: 'mr-2', baseCommit: 'base-1', headCommit: 'head-1' },
		])
		if (includeBranches) {
			expect(review.branches).toContainEqual({
				branch: 'main',
				commit: 'base-2',
				default: true,
			})
		} else {
			expect(review.branches).toEqual([])
		}
		expect(mockModule.listArtifactServerRefs).toHaveBeenCalledOnce()
	},
)

test('live request closes when its hidden merge ref is not the current main', async () => {
	mockModule.listArtifactServerRefs.mockResolvedValue([
		{ ref: 'refs/heads/main', oid: 'base-1' },
		{ ref: 'refs/heads/kody/merge/mr-1', oid: 'merge-1' },
	])

	await getPackageMergeRequestForPackage({
		env: testEnv(),
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'owner-1',
		requestId: 'mr-1',
	})

	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			status: 'closed',
			rejectReason: 'branch deleted',
		}),
	)
})

test('publishers may reject while an opener without publish may close their request', async () => {
	const env = testEnv()
	mockModule.authorize.mockImplementation(async (_ctx, permission) => {
		if (permission === 'package:publish') throw denied()
	})
	await expect(
		rejectPackageMergeRequest({
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'other-person',
			requestId: 'mr-1',
		}),
	).rejects.toMatchObject({ code: 'permission_denied' })

	mockModule.authorize.mockResolvedValue(undefined)
	mockModule.deleteMergeRequestBranch.mockClear()
	mockModule.resolvePackageMergeRequest.mockClear()
	await rejectPackageMergeRequest({
		env,
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'owner-1',
		requestId: 'mr-1',
		reason: '  needs more work  ',
	})
	expect(mockModule.deleteMergeRequestBranch).toHaveBeenCalledWith({
		sourceId: 'source-1',
		ownerUserId: 'owner-1',
		branch: 'agent/change',
	})
	expect(
		mockModule.deleteMergeRequestBranch.mock.invocationCallOrder[0],
	).toBeLessThan(
		mockModule.resolvePackageMergeRequest.mock.invocationCallOrder[0]!,
	)
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({
			status: 'rejected',
			rejectReason: 'needs more work',
		}),
	)
	mockModule.resolvePackageMergeRequest.mockClear()
	mockModule.deleteMergeRequestBranch.mockRejectedValueOnce(
		new Error('Branch deletion failed.'),
	)
	await expect(
		rejectPackageMergeRequest({
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'owner-1',
			requestId: 'mr-1',
		}),
	).rejects.toThrow('Branch deletion failed.')
	expect(mockModule.resolvePackageMergeRequest).not.toHaveBeenCalled()
	mockModule.resolvePackageMergeRequest.mockClear()
	mockModule.deleteMergeRequestBranch.mockResolvedValue(undefined)
	mockModule.authorize.mockRejectedValueOnce(denied())
	await rejectPackageMergeRequest({
		env,
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'opener-1',
		requestId: 'mr-1',
		reason: 'closing my request',
	})
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({
			status: 'closed',
			rejectReason: 'closing my request',
		}),
	)
})

test('a publisher who opened a request can reject it', async () => {
	const env = testEnv()
	await rejectPackageMergeRequest({
		env,
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'opener-1',
		requestId: 'mr-1',
		reason: 'rejecting my own request',
	})

	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({
			status: 'rejected',
			rejectReason: 'rejecting my own request',
		}),
	)
})

test('a merged codemod request records its ledger item as applied', async () => {
	const env = testEnv()
	mockModule.getPackageMergeRequest.mockResolvedValue({
		...mockModule.request,
		requestedByUserId: 'kody',
		codemodId: 'codemod-1',
	} as never)

	await mergePackageMergeRequest({
		env,
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'owner-1',
		via: 'website',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'base-1',
	})

	expect(mockModule.updatePackageCodemodRunItem).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({ id: 'item-1', status: 'applied' }),
	)
})

test.each([
	{ actor: 'kody', recordedHead: 'head-1', enforcement: false },
	{ actor: 'kody', recordedHead: 'other-head', enforcement: undefined },
	{ actor: 'opener-1', recordedHead: 'head-1', enforcement: undefined },
])(
	'only the recorded platform codemod commit gets advisory capability checks ($actor, $recordedHead)',
	async ({ actor, recordedHead, enforcement }) => {
		const env = testEnv(recordedHead)
		const request = {
			...mockModule.request,
			branch: 'kody/codemod-0018',
			requestedByUserId: actor,
			codemodId: '0018',
		}
		mockModule.getPackageMergeRequestForOwner.mockResolvedValue(
			request as never,
		)
		mockModule.getPackageMergeRequest.mockResolvedValue(request as never)
		mockModule.listArtifactServerRefs.mockResolvedValue([
			{ ref: 'refs/heads/kody/codemod-0018', oid: 'head-1' },
		])

		await mergePackageMergeRequest({
			env,
			packageId: 'package-1',
			requestId: 'mr-1',
			ownerUserId: 'owner-1',
			mergerUserId: 'owner-1',
			via: 'website',
			expectedHeadCommit: 'head-1',
			expectedBaseCommit: 'base-1',
		})

		const [payload] = mockModule.mergePackageRequest.mock.calls[0] ?? []
		expect(payload).toBeDefined()
		expect(payload?.enforceAppCapabilities).toBe(enforcement)
		expect(payload).not.toHaveProperty('requirePackageDocs')
	},
)

test('locked agent merge returns owner guidance but website merge allows locked publish', async () => {
	const env = testEnv()
	mockModule.savedPackage.lockedAt = '2026-01-01T00:00:00.000Z'
	mockModule.mergePackageRequest.mockResolvedValueOnce({
		status: 'owner_must_merge',
		request_url: 'https://kody.test/@owner/package?merge_request=mr-1',
	})
	const agentResult = await mergePackageMergeRequest({
		env,
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'person-1',
		via: 'agent',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'base-1',
	})
	expect(agentResult).toMatchObject({
		status: 'owner_must_merge',
		request_url: 'https://kody.test/@owner/package?merge_request=mr-1',
	})
	expect(mockModule.mergePackageRequest).toHaveBeenCalled()

	const websiteResult = await mergePackageMergeRequest({
		env,
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'owner-1',
		via: 'website',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'base-1',
		credentialNeedsApproved: true,
	})
	expect(websiteResult).toMatchObject({ status: 'merged' })
	expect(mockModule.mergePackageRequest).toHaveBeenCalledWith(
		expect.objectContaining({
			via: 'website',
			protectedMainMerge: true,
			mergerUserId: 'owner-1',
		}),
	)
})

test('locked merge returns unpublished default-branch commit details unchanged', async () => {
	const env = testEnv()
	mockModule.savedPackage.lockedAt = '2026-01-01T00:00:00.000Z'
	mockModule.mergePackageRequest.mockResolvedValueOnce({
		status: 'main_not_published',
		current_base_commit: 'main-tip',
		published_commit: null,
	})
	const result = await mergePackageMergeRequest({
		env,
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'person-1',
		via: 'agent',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'base-1',
	})
	expect(result).toEqual({
		status: 'main_not_published',
		current_base_commit: 'main-tip',
		published_commit: null,
	})
})

test('merge uses the refreshed default-branch pin after another request advances main', async () => {
	mockModule.resolveArtifactDefaultBranchHead.mockResolvedValue({
		commit: 'base-2',
		defaultBranch: 'main',
	})

	const result = await mergePackageMergeRequest({
		env: testEnv(),
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'owner-1',
		via: 'website',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'base-2',
	})

	expect(result).toMatchObject({ status: 'merged' })
	expect(mockModule.mergePackageRequest).toHaveBeenCalledWith(
		expect.objectContaining({ expectedBaseCommit: 'base-2' }),
	)
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			status: 'merged',
			baseCommit: 'base-2',
		}),
	)
})

test('finish-publishing retry preserves the stored base when main equals the merge', async () => {
	mockModule.resolveArtifactDefaultBranchHead.mockResolvedValue({
		commit: 'merge-1',
		defaultBranch: 'main',
	})
	const env = testEnv()

	await mergePackageMergeRequest({
		env,
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'owner-1',
		via: 'website',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'merge-1',
	})

	const resolveInput = mockModule.resolvePackageMergeRequest.mock.calls[0]?.[1]
	expect(resolveInput).not.toHaveProperty('baseCommit')
})

test('merge reconciles instead of returning stale when main and release already serve the requested head commit', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		repo_id: 'repo-1',
		published_commit: 'head-1',
	})
	mockModule.resolveArtifactDefaultBranchHead.mockResolvedValue({
		commit: 'head-1',
		defaultBranch: 'main',
	})
	mockModule.mergePackageRequest.mockResolvedValueOnce({
		status: 'merged',
		merged_commit: 'head-1',
		published_commit: 'head-1',
	})

	const result = await mergePackageMergeRequest({
		env: testEnv(),
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'owner-1',
		via: 'website',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'base-1',
	})

	expect(result).toMatchObject({
		status: 'merged',
		merged_commit: 'head-1',
		published_commit: 'head-1',
	})
	expect(mockModule.mergePackageRequest).toHaveBeenCalledWith(
		expect.objectContaining({
			expectedHeadCommit: 'head-1',
			expectedBaseCommit: 'base-1',
		}),
	)
})

test('website merge acknowledges an upstream commit contained in the merged tree', async () => {
	const env = testEnv()
	mockModule.savedPackage.lockedAt = '2026-01-01T00:00:00.000Z'
	mockModule.getCommunityForkByForkedPackageId.mockResolvedValueOnce({
		listingId: 'listing-1',
	})
	mockModule.getCommunityListingById.mockResolvedValueOnce({
		pinnedCommit: 'upstream-1',
	})
	mockModule.checkSourceRepoCommitAncestry.mockResolvedValueOnce({
		isAncestor: true,
	})

	await mergePackageMergeRequest({
		env,
		packageId: 'package-1',
		requestId: 'mr-1',
		ownerUserId: 'owner-1',
		mergerUserId: 'owner-1',
		via: 'website',
		expectedHeadCommit: 'head-1',
		expectedBaseCommit: 'base-1',
	})

	expect(mockModule.checkSourceRepoCommitAncestry).toHaveBeenCalledWith({
		env,
		repoId: 'repo-1',
		ancestor: 'upstream-1',
		descendant: 'merge-1',
	})
	expect(mockModule.absorbCommunityForkUpstream).toHaveBeenCalledWith({
		env,
		userId: 'owner-1',
		packageId: 'package-1',
		originCommit: 'upstream-1',
	})
})

test.each([
	{
		scenario:
			'records the upstream pin without requiring it in the merged tree',
		expectedOrigin: 'upstream-pin',
		warns: false,
	},
	{
		scenario: 'records a valid earlier pin without clearing the newer update',
		nextPin: 'upstream-next',
		pinAncestry: true,
		expectedOrigin: 'upstream-pin',
		warns: false,
	},
	{
		scenario: 'warns when the current listing history is unreadable',
		nextPin: 'upstream-next',
		pinAncestry: null,
		expectedOrigin: 'upstream-old',
		warns: true,
	},
	{
		scenario:
			'warns when the stored commit is not in the current listing history',
		nextPin: 'upstream-next',
		pinAncestry: false,
		expectedOrigin: 'upstream-old',
		warns: true,
	},
	{
		scenario: 'does not roll back an already absorbed newer pin',
		nextPin: 'upstream-next',
		pinAncestry: true,
		newerOrigin: true,
		expectedOrigin: 'upstream-next',
		warns: false,
	},
	{
		scenario: 'does not overwrite an origin advanced during the ancestry check',
		nextPin: 'upstream-next',
		pinAncestry: true,
		racingOrigin: true,
		expectedOrigin: 'upstream-next',
		warns: true,
	},
])('publishing and merging a locked fork $scenario', async (fixture) => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(`
		INSERT INTO users (stable_user_id, username, email, password_hash)
			VALUES ('owner-1', 'owner', 'owner@example.com', 'test-password-hash');
		INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			VALUES ('package-1', 'owner-1', '@owner/package', 'package', '', 'source-1');
		INSERT INTO entity_sources
			(id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, created_at, updated_at)
			VALUES ('source-1', 'owner-1', 'package', 'package-1', 'repo-1', 'base-1', 'base-1', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO community_listings
			(id, owner_user_id, package_id, source_id, kody_id, name, description, license, pinned_commit)
			VALUES ('listing-1', 'upstream', 'upstream-package', 'upstream-source', 'package', '@upstream/package', '', 'MIT', 'upstream-pin');
		INSERT INTO community_forks
			(id, listing_id, forker_user_id, origin_commit, forked_package_id, forked_source_id, target_kody_id)
			VALUES ('fork-1', 'listing-1', 'owner-1', 'upstream-old', 'package-1', 'source-1', 'package');
	`)
	const APP_DB = createD1FromSqlite(sqlite)
	const env = { APP_DB } as Env
	const [requests, community, service, packages] = await Promise.all([
		vi.importActual<typeof MergeRequestsRepo>(
			'#worker/package-capabilities/merge-requests-repo.ts',
		),
		vi.importActual<typeof CommunityRepo>('#worker/community/repo.ts'),
		vi.importActual<typeof CommunityService>('#worker/community/service.ts'),
		vi.importActual<typeof PackageRepo>('#worker/package-registry/repo.ts'),
	])
	mockModule.savedPackage.lockedAt = '2026-01-01T00:00:00.000Z'
	mockModule.listArtifactServerRefs.mockResolvedValue([
		{ ref: 'refs/heads/agent/change', oid: 'base-1' },
	])
	const publishSession = vi.fn(async () => ({
		status: 'merge_request_ready',
		sessionId: 'session-1',
		pendingCommit: 'base-1',
		currentPublishedCommit: 'base-1',
		packageId: 'package-1',
		branch: 'agent/change',
		title: 'Track upstream',
	}))
	mockModule.repoSessionRpc.mockImplementationOnce(() => ({
		mergePackageRequest: mockModule.mergePackageRequest,
		deleteMergeRequestBranch: mockModule.deleteMergeRequestBranch,
		getSessionInfo: async () => ({ entity_type: 'package' }),
		publishSession,
	}))
	mockModule.insertPackageMergeRequest.mockImplementationOnce(
		requests.insertPackageMergeRequest,
	)
	mockModule.getPackageMergeRequestForOwner.mockImplementationOnce(
		requests.getPackageMergeRequestForOwner,
	)
	mockModule.getPackageMergeRequest
		.mockImplementationOnce(requests.getPackageMergeRequest)
		.mockImplementationOnce(requests.getPackageMergeRequest)
	mockModule.resolvePackageMergeRequest.mockImplementationOnce((...args) =>
		requests.resolvePackageMergeRequest(
			...(args as Parameters<typeof requests.resolvePackageMergeRequest>),
		),
	)
	const packageRef = { userId: 'owner-1', packageId: 'package-1' }
	const loadFork = async () =>
		await community.getCommunityForkByForkedPackageId(APP_DB, {
			forkerUserId: packageRef.userId,
			forkedPackageId: packageRef.packageId,
		})
	mockModule.getCommunityForkByForkedPackageId
		.mockImplementationOnce(loadFork)
		.mockImplementationOnce(loadFork)
	const loadListing = async () =>
		await community.getCommunityListingById(APP_DB, {
			listingId: 'listing-1',
			includeDelisted: false,
		})
	mockModule.getCommunityListingById
		.mockImplementationOnce(loadListing)
		.mockImplementationOnce(loadListing)
	mockModule.absorbCommunityForkUpstream.mockImplementationOnce(
		async (input) => {
			await service.absorbCommunityForkUpstream(input)
		},
	)
	mockModule.mergePackageRequest.mockImplementationOnce(async () => {
		sqlite.exec(
			`UPDATE entity_sources SET published_commit = 'merge-1', serving_commit = 'merge-1'`,
		)
		return {
			status: 'merged',
			merged_commit: 'merge-1',
			published_commit: 'merge-1',
		}
	})

	const { repoPublishSessionCapability } =
		await import('#mcp/capabilities/repo/repo-publish-session.ts')
	const result = await repoPublishSessionCapability.handler(
		{ session_id: 'session-1', absorbed_upstream_commit: 'upstream-pin' },
		{
			env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				user: {
					userId: personIdFromStored('owner-1'),
					email: 'owner@example.com',
					displayName: 'Owner',
					username: 'owner',
				},
				baseUrl: 'https://kody.test',
			}),
		},
	)
	expect(result).toMatchObject({
		status: 'merge_request_opened',
		pending_commit: 'base-1',
		absorbed_upstream_commit: 'upstream-pin',
	})
	if (result.status !== 'merge_request_opened') throw new Error(result.status)
	expect(result.message).toContain(
		'Merging will record upstream commit upstream-pin as absorbed.',
	)
	const provenance = async () => {
		const record = await packages.getSavedPackageWithCommunityProvenanceById(
			APP_DB,
			packageRef,
		)
		return (
			await applySavedPackageForkListingAncestry({
				env,
				records: record ? [record] : [],
			})
		)[0]
	}
	await expect(provenance()).resolves.toMatchObject({
		originCommit: 'upstream-old',
		listingAhead: true,
	})
	const nextPin = fixture.nextPin
	const advanceOrigin = () =>
		sqlite
			.prepare('UPDATE community_forks SET origin_commit = ?')
			.run('upstream-next')
	if (nextPin) {
		sqlite
			.prepare('UPDATE community_listings SET pinned_commit = ?')
			.run(nextPin)
		if (fixture.newerOrigin) advanceOrigin()
		mockModule.listingPinIsAncestorOfForkTip.mockImplementationOnce(
			async () => fixture.pinAncestry ?? null,
		)
	}
	if (fixture.newerOrigin) {
		const isAncestor = async (input: {
			listingPinnedCommit: string
			forkTip: string
		}) =>
			input.listingPinnedCommit === 'upstream-pin' && input.forkTip === nextPin
		mockModule.listingPinIsAncestorOfForkTip
			.mockImplementationOnce(isAncestor)
			.mockImplementationOnce(isAncestor)
	} else if (!fixture.warns || fixture.racingOrigin) {
		mockModule.listingPinIsAncestorOfForkTip.mockImplementationOnce(
			async ({ listingPinnedCommit, forkTip }) => {
				if (fixture.racingOrigin) advanceOrigin()
				return (
					listingPinnedCommit === 'upstream-old' && forkTip === 'upstream-pin'
				)
			},
		)
	}
	const merged = await mergePackageMergeRequest({
		env,
		packageId: 'package-1',
		requestId: result.request_id,
		ownerUserId: 'owner-1',
		mergerUserId: 'owner-1',
		via: 'website',
		expectedHeadCommit: 'base-1',
		expectedBaseCommit: 'base-1',
	})
	expect(merged.status).toBe('merged')
	if (fixture.warns) {
		expect(merged.upstream_absorb_warning).toContain(
			'Upstream commit upstream-pin was not recorded as absorbed.',
		)
		expect(merged.upstream_absorb_warning).toContain(
			'absorb it separately with repoPublishSession and absorbed_upstream_commit',
		)
	} else {
		expect(merged.upstream_absorb_warning).toBeUndefined()
	}
	await expect(
		requests.getPackageMergeRequest(APP_DB, {
			id: result.request_id,
			packageId: 'package-1',
			ownerUserId: 'owner-1',
		}),
	).resolves.toMatchObject({ status: 'merged' })

	expect(mockModule.checkSourceRepoCommitAncestry).not.toHaveBeenCalled()
	expect(mockModule.absorbCommunityForkUpstream).toHaveBeenCalledWith({
		env,
		userId: 'owner-1',
		packageId: 'package-1',
		originCommit: 'upstream-pin',
		publishedRevision: { sourceId: 'source-1', commit: 'merge-1' },
	})
	await expect(provenance()).resolves.toMatchObject({
		originCommit: fixture.expectedOrigin,
		listingAhead: fixture.expectedOrigin !== (nextPin ?? 'upstream-pin'),
	})
})

test('non-owner merge request notice is plain text and excludes the description', async () => {
	const env = testEnv()
	const description = 'Do not email this agent-authored description.'
	mockModule.request.title = 'Add a feature'
	mockModule.request.description = description
	mockModule.resolveTransactionalEmailConfig.mockReturnValue({
		fromEmail: 'kody@example.com',
	})
	mockModule.ownerRecipients.push({
		userId: 'owner-1',
		email: 'owner@example.com',
	})

	await openPackageMergeRequest({
		env,
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'opener-1',
		branch: 'agent/change',
		title: mockModule.request.title,
		description,
	})
	expect(mockModule.waitUntil).toHaveBeenCalledOnce()
	await Promise.all(mockModule.noticePromises)

	const sent = mockModule.sendGatedTransactionalEmail.mock.calls[0]?.[0] as
		| {
				kind: string
				category: string
				message: { subject: string; text: string; html: string }
		  }
		| undefined
	expect(sent).toMatchObject({
		kind: 'package_owner_notice',
		category: 'essential',
		message: {
			subject: 'Merge request opened for @owner/package',
			text: [
				'Add a feature',
				'Package: @owner/package',
				'Opened by: Agent Author (@agent-author)',
				'Review: https://kody.test/@owner/package?merge_request=mr-1',
			].join('\n\n'),
		},
	})
	const body = sent?.message.text ?? ''
	expect(body).not.toContain(description)
	expect(sent?.message.html).not.toContain(description)
	expect(sent?.message.html).not.toMatch(/<\/?(?:p|a)\b/iu)
})

test('opening a request as an organization owner sends no owner email', async () => {
	const env = testEnv()
	mockModule.savedPackage.userId = 'owner-org'
	mockModule.ownerMembership = true
	mockModule.resolveTransactionalEmailConfig.mockReturnValue({
		fromEmail: 'kody@example.com',
	})
	mockModule.ownerRecipients.push({
		userId: 'owner-1',
		email: 'owner@example.com',
	})

	await openPackageMergeRequest({
		env,
		ownerUserId: 'owner-org',
		packageId: 'package-1',
		actorUserId: 'owner-1',
		branch: 'agent/change',
		title: 'Add a feature',
	})

	expect(mockModule.waitUntil).not.toHaveBeenCalled()
	expect(mockModule.sendGatedTransactionalEmail).not.toHaveBeenCalled()
})

test('owner notice failures are captured and never fail opening a request', async () => {
	const env = testEnv()
	consoleWarn.mockImplementation(() => {})
	mockModule.resolveTransactionalEmailConfig.mockReturnValue({
		fromEmail: 'kody@example.com',
	})
	mockModule.ownerRecipients.push({
		userId: 'owner-1',
		email: 'owner@example.com',
	})
	mockModule.sendGatedTransactionalEmail.mockRejectedValueOnce(
		new Error('email service unavailable'),
	)

	await expect(
		openPackageMergeRequest({
			env,
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'opener-1',
			branch: 'agent/change',
			title: 'Add a feature',
		}),
	).resolves.toBe(mockModule.request)
	await Promise.all(mockModule.noticePromises)
	expect(mockModule.captureException).toHaveBeenCalledOnce()
	expect(consoleWarn).toHaveBeenCalledWith(
		'package-merge-request-owner-email-failed',
		expect.objectContaining({ requestId: 'mr-1' }),
	)
})

test('an unknown merge request id is a 404 caller error', async () => {
	mockModule.getPackageMergeRequest.mockResolvedValueOnce(null as never)
	const missing = await getPackageMergeRequestForPackage({
		env: testEnv(),
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'owner-1',
		requestId: 'mr-missing',
	}).catch((error: unknown) => error)
	expect(isMcpCallerError(missing)).toBe(true)
	expect(isPackageMergeRequestNotFound(missing)).toBe(true)
	expect(toApiError(missing)).toMatchObject({
		status: 404,
		code: 'not_found',
		message: 'Merge request not found.',
	})
})

test('listing merge requests answers the same 404 for a missing package and one the caller cannot read', async () => {
	const list = () =>
		listPackageMergeRequestsForPackage({
			env: testEnv(),
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'outsider-1',
		}).catch((error: unknown) => error)
	mockModule.getSavedPackageById.mockResolvedValueOnce(null as never)
	const missing = await list()
	mockModule.loadOrgBindingForOrg.mockResolvedValueOnce(null as never)
	const notMember = await list()
	mockModule.authorize.mockRejectedValueOnce(denied())
	const unauthorized = await list()
	for (const error of [missing, notMember, unauthorized]) {
		expect(isPackageMergeRequestNotFound(error)).toBe(true)
		expect(toApiError(error)).toEqual(toApiError(missing))
		expect(toApiError(error)).toMatchObject({
			status: 404,
			code: 'not_found',
			message: 'Package not found.',
		})
	}
})

test('merging checks package access before looking up the request', async () => {
	for (const requestId of ['mr-1', 'mr-missing']) {
		mockModule.authorize.mockRejectedValueOnce(denied())
		await expect(
			mergePackageMergeRequest({
				env: testEnv(),
				ownerUserId: 'owner-1',
				packageId: 'package-1',
				mergerUserId: 'outsider-1',
				requestId,
				via: 'website',
				expectedHeadCommit: 'head',
				expectedBaseCommit: 'base',
			}).catch((error: unknown) => toApiError(error)),
		).resolves.toMatchObject({
			status: 404,
			code: 'not_found',
			message: 'Package not found.',
		})
	}
	expect(mockModule.getPackageMergeRequestForOwner).not.toHaveBeenCalled()
})

test('editing an unknown merge request id is the same 404 as reading it', async () => {
	mockModule.getPackageMergeRequest.mockResolvedValueOnce(null as never)
	const missing = await updatePackageMergeRequest({
		env: testEnv(),
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'owner-1',
		requestId: 'mr-missing',
		title: 'Edit',
		description: '',
	}).catch((error: unknown) => error)
	expect(toApiError(missing)).toMatchObject({
		status: 404,
		code: 'not_found',
		message: 'Merge request not found.',
	})
})

test('rejecting before the access check does not tell an unknown id from a resolved one', async () => {
	const reject = () =>
		rejectPackageMergeRequest({
			env: testEnv(),
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'outsider-1',
			requestId: 'mr-1',
		}).catch((error: unknown) => error)
	mockModule.getPackageMergeRequest.mockResolvedValueOnce(null as never)
	const unknown = await reject()
	mockModule.getPackageMergeRequest.mockResolvedValueOnce({
		...mockModule.request,
		status: 'merged',
	} as never)
	const resolved = await reject()
	expect(isMcpCallerError(unknown)).toBe(true)
	expect(toApiError(unknown)).toEqual(toApiError(resolved))
})

test('an authorization outage while listing merge requests stays a server error', async () => {
	mockModule.authorize.mockRejectedValueOnce(
		new AuthorizationUnavailableError(),
	)
	await expect(
		listPackageMergeRequestsForPackage({
			env: testEnv(),
			ownerUserId: 'owner-1',
			packageId: 'package-1',
			actorUserId: 'owner-1',
		}),
	).rejects.toBeInstanceOf(AuthorizationUnavailableError)
})
