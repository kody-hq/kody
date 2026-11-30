import { beforeEach, expect, test, vi } from 'vitest'

const mockModule = vi.hoisted(() => {
	const request = {
		id: 'mr-1',
		packageId: 'package-1',
		ownerUserId: 'owner-1',
		branch: 'agent/change',
		baseCommit: 'base-1',
		headCommit: 'head-1',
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
	const mergePackageRequest = vi.fn(async () => ({
		status: 'merged' as const,
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	}))
	return {
		request,
		savedPackage,
		mergePackageRequest,
		authorize: vi.fn(async (_ctx: unknown, _permission: unknown) => undefined),
		packageResource: vi.fn(() => ({})),
		buildMcpUserContextFromGrantProps: vi.fn(
			async (_env: unknown, input: { userId: string }) => ({
				userId: input.userId,
				username: 'owner',
			}),
		),
		loadOrgBindingForOrg: vi.fn(async () => ({})),
		deriveRequestContext: vi.fn(() => ({})),
		getSavedPackageById: vi.fn(async () => savedPackage),
		getEntitySourceById: vi.fn(async () => ({
			id: 'source-1',
			repo_id: 'repo-1',
		})),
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
		repoSessionRpc: vi.fn(() => ({
			mergePackageRequest,
			deleteMergeRequestBranch: vi.fn(async () => undefined),
		})),
		getPackageMergeRequest: vi.fn(async () => request),
		getPackageMergeRequestForOwner: vi.fn(async () => request),
		getOpenPackageMergeRequestForBranch: vi.fn(async () => null),
		insertPackageMergeRequest: vi.fn(async () => request),
		listPackageMergeRequests: vi.fn(async () => [request]),
		refreshPackageMergeRequestHead: vi.fn(async () => true),
		resolvePackageMergeRequest: vi.fn(async () => true),
		updatePackageMergeRequestDraft: vi.fn(async () => true),
		decidePackagePushRef: vi.fn(() => null),
		getAppBaseUrl: vi.fn(() => 'https://kody.test'),
		loadOrgOwnerRecipientEmails: vi.fn(async () => []),
		loadOrgSlug: vi.fn(async () => 'owner'),
		resolveTransactionalEmailConfig: vi.fn(() => null),
		sendGatedTransactionalEmail: vi.fn(async () => ({ ok: true })),
	}
})

vi.mock('#app/email/sender-config.ts', () => ({
	resolveTransactionalEmailConfig: (...args: Array<unknown>) =>
		mockModule.resolveTransactionalEmailConfig(...args),
}))
vi.mock('#worker/app-base-url.ts', () => ({
	getAppBaseUrl: (...args: Array<unknown>) => mockModule.getAppBaseUrl(...args),
}))
vi.mock('#worker/mcp-auth-user-context.ts', () => ({
	buildMcpUserContextFromGrantProps: (...args: Array<unknown>) =>
		mockModule.buildMcpUserContextFromGrantProps(...args),
}))
vi.mock('#worker/authorization/authorize.ts', () => ({
	authorize: (...args: Array<unknown>) => mockModule.authorize(...args),
	packageResource: (...args: Array<unknown>) =>
		mockModule.packageResource(...args),
}))
vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForOrg: (...args: Array<unknown>) =>
		mockModule.loadOrgBindingForOrg(...args),
}))
vi.mock('#worker/request-context/request-context.ts', () => ({
	deriveRequestContext: (...args: Array<unknown>) =>
		mockModule.deriveRequestContext(...args),
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...args),
}))
vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		mockModule.getEntitySourceById(...args),
}))
vi.mock('#worker/repo/artifacts.ts', () => ({
	listArtifactServerRefs: (...args: Array<unknown>) =>
		mockModule.listArtifactServerRefs(...args),
	resolveArtifactDefaultBranchHead: (...args: Array<unknown>) =>
		mockModule.resolveArtifactDefaultBranchHead(...args),
	resolveArtifactSourceRepo: (...args: Array<unknown>) =>
		mockModule.resolveArtifactSourceRepo(...args),
}))
vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: (...args: Array<unknown>) =>
		mockModule.repoSessionRpc(...args),
}))
vi.mock('#worker/package-capabilities/merge-requests-repo.ts', () => ({
	getPackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.getPackageMergeRequest(...args),
	getPackageMergeRequestForOwner: (...args: Array<unknown>) =>
		mockModule.getPackageMergeRequestForOwner(...args),
	getOpenPackageMergeRequestForBranch: (...args: Array<unknown>) =>
		mockModule.getOpenPackageMergeRequestForBranch(...args),
	insertPackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.insertPackageMergeRequest(...args),
	listPackageMergeRequests: (...args: Array<unknown>) =>
		mockModule.listPackageMergeRequests(...args),
	refreshPackageMergeRequestHead: (...args: Array<unknown>) =>
		mockModule.refreshPackageMergeRequestHead(...args),
	resolvePackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.resolvePackageMergeRequest(...args),
	updatePackageMergeRequestDraft: (...args: Array<unknown>) =>
		mockModule.updatePackageMergeRequestDraft(...args),
}))
vi.mock('#worker/repo/package-push-ref-policy.ts', () => ({
	decidePackagePushRef: (...args: Array<unknown>) =>
		mockModule.decidePackagePushRef(...args),
}))
vi.mock('#worker/email/transactional-send-policy.ts', () => ({
	sendGatedTransactionalEmail: (...args: Array<unknown>) =>
		mockModule.sendGatedTransactionalEmail(...args),
}))
vi.mock('#worker/orgs/owner-emails.ts', () => ({
	loadOrgOwnerRecipientEmails: (...args: Array<unknown>) =>
		mockModule.loadOrgOwnerRecipientEmails(...args),
	loadOrgSlug: (...args: Array<unknown>) => mockModule.loadOrgSlug(...args),
}))

const {
	mergePackageMergeRequest,
	openPackageMergeRequest,
	rejectPackageMergeRequest,
	updatePackageMergeRequest,
} = await import('./package-merge-requests.ts')

function testEnv() {
	const APP_DB = {
		prepare(query: string) {
			return {
				bind(..._values: Array<unknown>) {
					return {
						async first() {
							if (query.includes('FROM users')) {
								return {
									display_name: 'Owner',
									username: 'owner',
									email: 'owner@example.com',
								}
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
	mockModule.authorize.mockResolvedValue(undefined)
	mockModule.getPackageMergeRequestForOwner.mockResolvedValue(
		mockModule.request,
	)
	mockModule.getPackageMergeRequest.mockResolvedValue(mockModule.request)
	mockModule.listArtifactServerRefs.mockResolvedValue([
		{ ref: 'refs/heads/agent/change', oid: 'head-1' },
	])
	mockModule.mergePackageRequest.mockResolvedValue({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	})
})

test('opening a request requires package:write while merging requires package:publish', async () => {
	const env = testEnv()
	mockModule.authorize.mockImplementation(async (_ctx, permission) => {
		if (permission === 'package:write') throw new Error('denied')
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
		if (permission === 'package:publish') throw new Error('denied')
	})
	await expect(
		mergePackageMergeRequest({
			env,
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

test('publishers may reject while an opener may close their own request', async () => {
	const env = testEnv()
	mockModule.authorize.mockImplementation(async (_ctx, permission) => {
		if (permission === 'package:publish') throw new Error('denied')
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
	await rejectPackageMergeRequest({
		env,
		ownerUserId: 'owner-1',
		packageId: 'package-1',
		actorUserId: 'owner-1',
		requestId: 'mr-1',
		reason: '  needs more work  ',
	})
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({
			status: 'rejected',
			rejectReason: 'needs more work',
		}),
	)
	mockModule.resolvePackageMergeRequest.mockClear()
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

test('locked agent merge returns owner guidance but website merge allows locked publish', async () => {
	const env = testEnv()
	mockModule.savedPackage.lockedAt = '2026-01-01T00:00:00.000Z'
	const agentResult = await mergePackageMergeRequest({
		env,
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
	expect(mockModule.mergePackageRequest).not.toHaveBeenCalled()

	const websiteResult = await mergePackageMergeRequest({
		env,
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
			allowLockedPublish: true,
			mergerUserId: 'owner-1',
		}),
	)
})
