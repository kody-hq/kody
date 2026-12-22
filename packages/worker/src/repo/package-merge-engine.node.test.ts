import { beforeEach, expect, test, vi } from 'vitest'

const mockModule = vi.hoisted(() => {
	const refs = new Map<string, string>()
	let candidate = 'merge-1'
	return {
		refs,
		get candidate() {
			return candidate
		},
		set candidate(value: string) {
			candidate = value
		},
		getEntitySourceById: vi.fn(async () => ({
			id: 'source-1',
			user_id: 'org-1',
			entity_kind: 'package',
			entity_id: 'package-1',
			repo_id: 'repo-1',
			published_commit: 'base-1' as string | null,
		})),
		getSavedPackageById: vi.fn(async () => ({
			id: 'package-1',
			userId: 'org-1',
			lockedAt: null as string | null,
		})),
		resolvePackageMergeRequest: vi.fn(async (..._args: Array<unknown>) => true),
		getPackageMergeRequest: vi.fn<
			() => Promise<{ status: string; mergedCommit: string | null } | null>
		>(async () => null),
		publishedPublishChecksAreCurrent: vi.fn(async () => true),
		checkSourceRepoCommitAncestry: vi.fn(
			async (input: { ancestor: string; descendant: string }) => ({
				ancestor: input.ancestor,
				descendant: input.descendant,
				result: 'ancestor' as const,
				isAncestor: true as boolean | null,
				unknownCommits: [] as Array<string>,
			}),
		),
		pushPackageRef: vi.fn(
			async (input: {
				ref: string
				remoteRef?: string
				delete?: boolean
				onPrePush?: (input: {
					remoteRef: { ref: string; oid: string }
				}) => boolean | Promise<boolean>
			}) => {
				if (input.delete) {
					const ref = input.remoteRef ?? `refs/heads/${input.ref}`
					const oid =
						refs.get(ref) ?? '0000000000000000000000000000000000000000'
					if (
						input.onPrePush &&
						!(await input.onPrePush({ remoteRef: { ref, oid } }))
					) {
						throw new Error('Push canceled by pre-push callback.')
					}
					if (refs.get(ref) === oid) refs.delete(ref)
				} else if (input.remoteRef) {
					refs.set(`refs/heads/${input.remoteRef}`, candidate)
				} else {
					refs.set(`refs/heads/${input.ref}`, candidate)
				}
			},
		),
		resolveArtifactSourceRepo: vi.fn(async () => ({
			info: async () => ({
				remote: 'https://artifacts.test/repo',
				defaultBranch: 'main',
			}),
			createToken: async () => ({ plaintext: 'short-token' }),
		})),
		listArtifactServerRefs: vi.fn(async (input: { prefix: string }) =>
			Array.from(refs, ([ref, oid]) => ({ ref, oid })).filter((entry) =>
				entry.ref.startsWith(input.prefix),
			),
		),
		buildArtifactsGitAuth: vi.fn(() => ({
			username: 'x',
			password: 'short-token',
		})),
		buildAuthenticatedArtifactsRemote: vi.fn(
			() => 'https://x:short-token@artifacts.test/repo',
		),
		diffCredentialNeedsForPublish: vi.fn(async (): Promise<unknown> => null),
		notePackageAppPublishRequester: vi.fn(async () => undefined),
		createEphemeralGitWorkspace: vi.fn(() => ({ fs: {}, dir: '/tmp/merge' })),
		loadIsomorphicGit: vi.fn(async () => ({
			http: {},
			git: {
				clone: vi.fn(async () => undefined),
				fetch: vi.fn(async () => undefined),
				writeRef: vi.fn(async () => undefined),
				listFiles: vi.fn(async () => []),
				readBlob: vi.fn(async () => ({ blob: new Uint8Array() })),
				push: mockModule.pushPackageRef,
			},
		})),
		createPackageMergeCandidate: vi.fn(async () => ({
			branch: 'kody/merge/mr-1',
			commit: candidate,
		})),
		isRepoSessionRebaseStoppedMessage: vi.fn(() => false),
		reportHandledError: vi.fn(),
	}
})

const callMock = (mock: unknown, args: Array<unknown>) =>
	(mock as (...values: Array<unknown>) => unknown)(...args)

vi.mock('#worker/credentials/credential-needs-approval.ts', () => ({
	diffCredentialNeedsForPublish: (...args: Array<unknown>) =>
		callMock(mockModule.diffCredentialNeedsForPublish, args),
}))
vi.mock('#worker/package-runtime/package-app-authority.ts', () => ({
	notePackageAppPublishRequester: (...args: Array<unknown>) =>
		callMock(mockModule.notePackageAppPublishRequester, args),
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		callMock(mockModule.getSavedPackageById, args),
}))
vi.mock('#worker/package-capabilities/merge-requests-repo.ts', () => ({
	getPackageMergeRequest: mockModule.getPackageMergeRequest,
	resolvePackageMergeRequest: (...args: Array<unknown>) =>
		callMock(mockModule.resolvePackageMergeRequest, args),
}))
vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', () => ({
	publishedPublishChecksAreCurrent: (...args: Array<unknown>) =>
		callMock(mockModule.publishedPublishChecksAreCurrent, args),
}))
vi.mock('./artifacts.ts', () => ({
	buildArtifactsGitAuth: (...args: Array<unknown>) =>
		callMock(mockModule.buildArtifactsGitAuth, args),
	buildAuthenticatedArtifactsRemote: (...args: Array<unknown>) =>
		callMock(mockModule.buildAuthenticatedArtifactsRemote, args),
	listArtifactServerRefs: (...args: Array<unknown>) =>
		callMock(mockModule.listArtifactServerRefs, args),
	resolveArtifactSourceRepo: (...args: Array<unknown>) =>
		callMock(mockModule.resolveArtifactSourceRepo, args),
}))
vi.mock('./ephemeral-git-workspace.ts', () => ({
	createEphemeralGitWorkspace: (...args: Array<unknown>) =>
		callMock(mockModule.createEphemeralGitWorkspace, args),
}))
vi.mock('#worker/isomorphic-git-load.ts', () => ({
	loadIsomorphicGit: (...args: Array<unknown>) =>
		callMock(mockModule.loadIsomorphicGit, args),
}))
vi.mock('./package-merge-git.ts', () => ({
	createPackageMergeCandidate: (...args: Array<unknown>) =>
		callMock(mockModule.createPackageMergeCandidate, args),
}))
vi.mock('./commit-ancestry.ts', () => ({
	checkSourceRepoCommitAncestry: (...args: Array<unknown>) =>
		callMock(mockModule.checkSourceRepoCommitAncestry, args),
}))
vi.mock('./entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		callMock(mockModule.getEntitySourceById, args),
}))
vi.mock('./repo-session-caller-error.ts', () => ({
	isRepoSessionRebaseStoppedMessage: (...args: Array<unknown>) =>
		callMock(mockModule.isRepoSessionRebaseStoppedMessage, args),
}))
vi.mock('#worker/outbound/typed-failure.ts', () => ({
	reportHandledError: (...args: Array<unknown>) =>
		callMock(mockModule.reportHandledError, args),
}))

const { deletePackageSourceBranch, runPackageMergeEngine } =
	await import('./package-merge-engine.ts')

const baseRequest = {
	sessionId: 'source-1',
	requestId: 'mr-1',
	packageId: 'package-1',
	ownerUserId: 'org-1',
	sourceId: 'source-1',
	branch: 'agent/change',
	title: 'Add a change',
	defaultBranch: 'main',
	expectedHeadCommit: 'head-1',
	expectedBaseCommit: 'base-1',
	mergerUserId: 'person-1',
	mergerName: 'Merger',
	mergerEmail: 'merger@example.com',
	via: 'agent' as const,
	protectedMainMerge: false,
	credentialNeedsApproved: false,
	requestUrl: 'https://kody.test/@owner/package?merge_request=mr-1',
}

function setFreshRefs() {
	mockModule.refs.clear()
	mockModule.refs.set('refs/heads/main', 'base-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-1')
	mockModule.candidate = 'merge-1'
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'base-1',
	})
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: null,
	})
	mockModule.diffCredentialNeedsForPublish.mockResolvedValue(null)
}

beforeEach(() => {
	vi.clearAllMocks()
	setFreshRefs()
})

test('returns current ref pins without publishing when either pin is stale', async () => {
	mockModule.refs.set('refs/heads/agent/change', 'head-2')
	const publish = vi.fn()
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: { ...baseRequest, expectedHeadCommit: 'head-1' },
		publish,
	})
	expect(result).toEqual({
		status: 'stale',
		current_branch_commit: 'head-2',
		current_base_commit: 'base-1',
	})
	expect(publish).not.toHaveBeenCalled()
})

test('branch deletion uses the cloned default branch and the remote topic ref', async () => {
	await deletePackageSourceBranch({
		env: { APP_DB: {} } as Env,
		sourceId: 'source-1',
		ownerUserId: 'org-1',
		branch: 'agent/change',
	})

	expect(mockModule.pushPackageRef).toHaveBeenCalledWith(
		expect.objectContaining({
			ref: 'main',
			remoteRef: 'refs/heads/agent/change',
			delete: true,
		}),
	)
})

test('branch deletion is idempotent when the remote branch is already gone', async () => {
	mockModule.refs.delete('refs/heads/agent/change')

	await deletePackageSourceBranch({
		env: { APP_DB: {} } as Env,
		sourceId: 'source-1',
		ownerUserId: 'org-1',
		branch: 'agent/change',
	})

	expect(mockModule.pushPackageRef).not.toHaveBeenCalled()
})

test('locked agent merge returns the owner URL before changing repository refs', async () => {
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: '2026-01-01T00:00:00.000Z',
	})
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish: vi.fn(),
	})
	expect(result).toEqual({
		status: 'owner_must_merge',
		request_url: baseRequest.requestUrl,
	})
	expect(mockModule.createPackageMergeCandidate).not.toHaveBeenCalled()
})

test('locked merge refuses when the default branch differs from the published commit', async () => {
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: '2026-01-01T00:00:00.000Z',
	})
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'published-1',
	})
	const publish = vi.fn()
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: { ...baseRequest, via: 'website', protectedMainMerge: true },
		publish,
	})
	expect(result).toEqual({
		status: 'main_not_published',
		current_base_commit: 'base-1',
		published_commit: 'published-1',
	})
	expect(mockModule.createPackageMergeCandidate).not.toHaveBeenCalled()
	expect(publish).not.toHaveBeenCalled()
})

test('locked merge retry finalizes when main already equals its hidden candidate', async () => {
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: '2026-01-01T00:00:00.000Z',
	})
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	const publish = vi.fn(async ({ beforeFinalize, commit }) => {
		await beforeFinalize()
		return {
			status: 'published' as const,
			previous_commit: 'base-1',
			published_commit: commit,
			manifest: {} as never,
			checks: [],
		}
	})

	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			via: 'website',
			protectedMainMerge: true,
			credentialNeedsApproved: true,
		},
		publish,
	})

	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	})
	expect(publish).toHaveBeenCalled()
})

test('locked package with no published commit can merge through a request', async () => {
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: '2026-01-01T00:00:00.000Z',
	})
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: null,
	})
	const publish = vi.fn(async () => ({
		status: 'published' as const,
		previous_commit: null,
		published_commit: 'merge-1',
		manifest: {} as never,
		checks: [],
	}))
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: { ...baseRequest, via: 'website', protectedMainMerge: true },
		publish,
	})
	expect(result).toMatchObject({ status: 'merged', merged_commit: 'merge-1' })
	expect(publish).toHaveBeenCalled()
})

test('credential changes block agent merge without publishing or attribution', async () => {
	mockModule.diffCredentialNeedsForPublish.mockResolvedValue([
		{ key: 'API_TOKEN', change: 'added', after: {} },
	])
	const publish = vi.fn()
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish,
	})
	expect(result).toEqual({
		status: 'owner_must_merge',
		request_url: baseRequest.requestUrl,
	})
	expect(publish).not.toHaveBeenCalled()
	expect(mockModule.notePackageAppPublishRequester).not.toHaveBeenCalled()
})

test('a retry from landed main rebuilds the candidate for the newly reviewed topic', async () => {
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-2')
	mockModule.candidate = 'merge-2'
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			expectedBaseCommit: 'merge-1',
			expectedHeadCommit: 'head-2',
		},
		publish: async ({ beforeFinalize, commit }) => {
			await beforeFinalize()
			return {
				status: 'published',
				previous_commit: 'base-1',
				published_commit: commit,
				manifest: {} as never,
				checks: [],
			}
		},
	})
	expect(result).toMatchObject({ status: 'merged', merged_commit: 'merge-2' })
	expect(mockModule.createPackageMergeCandidate).toHaveBeenCalledWith(
		expect.objectContaining({ baseCommit: 'merge-1', headCommit: 'head-2' }),
	)
	expect(mockModule.refs.get('refs/heads/main')).toBe('merge-2')
})

test('failed finalize can retry from the merged main commit and records merger attribution', async () => {
	const env = { APP_DB: {} } as Env
	const first = await runPackageMergeEngine({
		env,
		request: baseRequest,
		publish: async ({ beforeFinalize }) => {
			await beforeFinalize()
			throw new Error('finalize unavailable')
		},
	})
	expect(first).toEqual({
		status: 'finish_publishing',
		merged_commit: 'merge-1',
	})
	expect(mockModule.refs.get('refs/heads/main')).toBe('merge-1')

	const second = await runPackageMergeEngine({
		env,
		request: baseRequest,
		publish: async ({ beforeFinalize, commit }) => {
			await beforeFinalize()
			return {
				status: 'published',
				previous_commit: 'base-1',
				published_commit: commit,
				manifest: {} as never,
				checks: [],
			} as never
		},
	})
	expect(second).toEqual({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	})
	expect(mockModule.notePackageAppPublishRequester).toHaveBeenCalledWith(
		expect.objectContaining({
			personId: 'person-1',
			commit: 'merge-1',
		}),
	)
	expect(mockModule.refs.has('refs/heads/agent/change')).toBe(false)
	expect(mockModule.refs.has('refs/heads/kody/merge/mr-1')).toBe(false)
})

test('merge resolves the request before deleting its topic branch', async () => {
	const env = { APP_DB: {} } as Env
	mockModule.resolvePackageMergeRequest.mockClear()
	const result = await runPackageMergeEngine({
		env,
		request: baseRequest,
		publish: async ({ beforeFinalize, commit }) => {
			await beforeFinalize()
			return {
				status: 'published',
				previous_commit: 'base-1',
				published_commit: commit,
				manifest: {} as never,
				checks: [],
			} as never
		},
	})

	expect(result).toMatchObject({ status: 'merged', merged_commit: 'merge-1' })
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({
			id: 'mr-1',
			packageId: 'package-1',
			ownerUserId: 'org-1',
			status: 'merged',
			mergedCommit: 'merge-1',
			baseCommit: 'base-1',
		}),
	)
	const topicDeletionIndex = mockModule.pushPackageRef.mock.calls.findIndex(
		([push]) => push.delete && push.remoteRef === 'refs/heads/agent/change',
	)
	expect(topicDeletionIndex).toBeGreaterThanOrEqual(0)
	expect(
		mockModule.resolvePackageMergeRequest.mock.invocationCallOrder[0],
	).toBeLessThan(
		mockModule.pushPackageRef.mock.invocationCallOrder[topicDeletionIndex]!,
	)
})

test('finish-publishing retry preserves the stored base when main equals candidate', async () => {
	setFreshRefs()
	mockModule.candidate = 'base-1'
	const env = { APP_DB: {} } as Env

	await runPackageMergeEngine({
		env,
		request: baseRequest,
		publish: async ({ beforeFinalize, commit }) => {
			await beforeFinalize()
			return {
				status: 'published',
				previous_commit: 'base-1',
				published_commit: commit,
				manifest: {} as never,
				checks: [],
			} as never
		},
	})

	const resolveInput = mockModule.resolvePackageMergeRequest.mock.calls[0]?.[1]
	expect(resolveInput).not.toHaveProperty('baseCommit')
})

test('merge keeps a topic branch that advanced after the reviewed head', async () => {
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish: async ({ beforeFinalize }) => {
			await beforeFinalize()
			mockModule.refs.set('refs/heads/agent/change', 'head-2')
			return {
				status: 'published',
				previous_commit: 'base-1',
				published_commit: 'merge-1',
				manifest: {} as never,
				checks: [],
			}
		},
	})

	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
		branch_kept_newer_commits: true,
	})
	expect(mockModule.refs.get('refs/heads/agent/change')).toBe('head-2')
	expect(mockModule.refs.has('refs/heads/kody/merge/mr-1')).toBe(false)
})

test('merge succeeds and reports a failed deletion of the reviewed topic branch', async () => {
	const push = mockModule.pushPackageRef.getMockImplementation()
	if (!push) throw new Error('Expected a package ref push mock.')
	mockModule.pushPackageRef.mockImplementation(async (input) => {
		if (input.delete && input.remoteRef === 'refs/heads/agent/change') {
			throw new Error('Topic branch deletion failed.')
		}
		await push(input)
	})
	const env = { APP_DB: {} } as Env
	const result = await runPackageMergeEngine({
		env,
		request: baseRequest,
		publish: async ({ beforeFinalize, commit }) => {
			await beforeFinalize()
			return {
				status: 'published',
				previous_commit: 'base-1',
				published_commit: commit,
				manifest: {} as never,
				checks: [],
			} as never
		},
	})

	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	})
	expect(mockModule.refs.get('refs/heads/agent/change')).toBe('head-1')
	expect(mockModule.reportHandledError).toHaveBeenCalledWith(
		'merge-request-branch-cleanup',
		expect.any(Error),
	)
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({ status: 'merged' }),
	)
})

test('clean website merge allows locked publish and does not require a credential row', async () => {
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: '2026-01-01T00:00:00.000Z',
	})
	const publish = vi.fn(async ({ beforeFinalize, commit }) => {
		await beforeFinalize()
		return {
			status: 'published' as const,
			previous_commit: 'base-1',
			published_commit: commit,
			manifest: {} as never,
			checks: [],
		} as never
	})
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			via: 'website',
			protectedMainMerge: true,
			credentialNeedsApproved: true,
		},
		publish,
	})
	expect(result.status).toBe('merged')
	expect(publish).toHaveBeenCalled()
})

test('binary-safe merge conflicts return the conflict result', async () => {
	mockModule.createPackageMergeCandidate.mockRejectedValueOnce(
		new Error('merge conflict'),
	)
	mockModule.isRepoSessionRebaseStoppedMessage.mockReturnValueOnce(true)
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish: vi.fn(),
	})
	expect(result).toEqual({ status: 'conflict' })
})

test('publish check failures return a compact check summary', async () => {
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish: vi.fn(async () => ({
			status: 'checks_failed' as const,
			run_id: 'run-1',
			manifest: null,
			failed_checks: [
				{ kind: 'manifest' as const, ok: false, message: 'invalid manifest' },
			],
		})),
	})
	expect(result).toEqual({
		status: 'checks_failed',
		checks: {
			run_id: 'run-1',
			failed_checks: [{ kind: 'manifest', message: 'invalid manifest' }],
			manifest_name: null,
		},
	})
})

test('a website merge whose publish throws a raw URL parse error reports a clear failure and leaves no partial state', async () => {
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: '2026-01-01T00:00:00.000Z',
	})
	const publish = vi.fn(async () => {
		throw new TypeError('Invalid URL string.')
	})
	const merge = runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			via: 'website',
			protectedMainMerge: true,
			credentialNeedsApproved: true,
		},
		publish,
	})
	await expect(merge).rejects.toThrow(
		'Merge did not publish: an internal error stopped publishing. Nothing was merged; main and the merge request are unchanged.',
	)
	await expect(merge).rejects.not.toThrow('Invalid URL')
	expect(publish).toHaveBeenCalledTimes(1)
	expect(mockModule.refs.get('refs/heads/main')).toBe('base-1')
	expect(mockModule.refs.get('refs/heads/agent/change')).toBe('head-1')
	expect(mockModule.refs.has('refs/heads/kody/merge/mr-1')).toBe(false)
	expect(mockModule.resolvePackageMergeRequest).not.toHaveBeenCalled()
	expect(mockModule.reportHandledError).toHaveBeenCalledWith(
		'merge-request-publish',
		expect.any(TypeError),
	)
})

test('a publish that fails with a domain message surfaces it and discards the hidden candidate', async () => {
	const merge = runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish: vi.fn(async () => {
			throw new Error('Package bundle could not be stored')
		}),
	})
	await expect(merge).rejects.toThrow(
		'Merge did not publish: Package bundle could not be stored. Nothing was merged; main and the merge request are unchanged.',
	)
	expect(mockModule.refs.get('refs/heads/main')).toBe('base-1')
	expect(mockModule.refs.has('refs/heads/kody/merge/mr-1')).toBe(false)
	expect(mockModule.resolvePackageMergeRequest).not.toHaveBeenCalled()
})

test('a locked retry that fails checks after main took the candidate keeps the recovery ref', async () => {
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		userId: 'org-1',
		lockedAt: '2026-01-01T00:00:00.000Z',
	})
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			via: 'website',
			protectedMainMerge: true,
			credentialNeedsApproved: true,
		},
		publish: vi.fn(async () => ({
			status: 'checks_failed' as const,
			run_id: 'run-1',
			manifest: null,
			failed_checks: [
				{ kind: 'manifest' as const, ok: false, message: 'invalid manifest' },
			],
		})),
	})
	expect(result.status).toBe('checks_failed')
	expect(mockModule.refs.get('refs/heads/kody/merge/mr-1')).toBe('merge-1')
})

test('reconciles without republishing when default branch and release already serve the requested head commit', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'head-1',
	})
	mockModule.refs.set('refs/heads/main', 'head-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-1')
	const publish = vi.fn()
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			expectedBaseCommit: 'head-1',
		},
		publish,
	})
	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'head-1',
		published_commit: 'head-1',
	})
	expect(publish).not.toHaveBeenCalled()
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			id: 'mr-1',
			status: 'merged',
			mergedCommit: 'head-1',
		}),
	)
	expect(mockModule.refs.has('refs/heads/agent/change')).toBe(false)
})

test('reconciles without republishing when default branch and release already serve the merge candidate and keeps newer topic commits', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'merge-1',
	})
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-2')
	const publish = vi.fn()
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish,
	})
	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
		branch_kept_newer_commits: true,
	})
	expect(publish).not.toHaveBeenCalled()
	expect(mockModule.resolvePackageMergeRequest).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			id: 'mr-1',
			status: 'merged',
			mergedCommit: 'merge-1',
			baseCommit: 'base-1',
		}),
	)
	expect(mockModule.refs.get('refs/heads/agent/change')).toBe('head-2')
	expect(mockModule.refs.has('refs/heads/kody/merge/mr-1')).toBe(false)
})

test.each(['already landed', 'new publish'])(
	'accepts an existing resolution only at the same commit after %s',
	async (path) => {
		const topicRef = 'refs/heads/agent/change'
		const alreadyLanded = path === 'already landed'
		const publish = vi.fn<
			Parameters<typeof runPackageMergeEngine>[0]['publish']
		>(async ({ beforeFinalize, commit }) => {
			await beforeFinalize()
			return {
				status: 'published',
				previous_commit: 'base-1',
				published_commit: commit,
				manifest: {} as never,
				checks: [],
			}
		})
		for (const stored of [
			{ status: 'rejected', mergedCommit: null },
			{ status: 'open', mergedCommit: null },
			{ status: 'merged', mergedCommit: 'other-commit' },
			{ status: 'merged', mergedCommit: 'merge-1' },
		]) {
			setFreshRefs()
			publish.mockClear()
			if (alreadyLanded) {
				mockModule.refs.set('refs/heads/main', 'merge-1')
				mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
				const source = await mockModule.getEntitySourceById()
				mockModule.getEntitySourceById.mockResolvedValue({
					...source,
					published_commit: 'merge-1',
				})
			}
			mockModule.resolvePackageMergeRequest.mockResolvedValueOnce(false)
			mockModule.getPackageMergeRequest.mockResolvedValueOnce(stored)
			const merge = runPackageMergeEngine({
				env: { APP_DB: {} } as Env,
				request: baseRequest,
				publish,
			})
			if (stored.mergedCommit === 'merge-1') {
				await expect(merge).resolves.toMatchObject({
					status: 'merged',
					merged_commit: 'merge-1',
				})
				expect(mockModule.refs.has(topicRef)).toBe(false)
			} else {
				await expect(merge).rejects.toThrow(
					'Merge request could not be resolved after publishing; its topic branch was kept.',
				)
				expect(mockModule.refs.get(topicRef)).toBe('head-1')
			}
			expect(publish).toHaveBeenCalledTimes(alreadyLanded ? 0 : 1)
		}
	},
)

test('deletePackageSourceBranch reports keptNewerCommits when topic ref advances before pre-push', async () => {
	mockModule.refs.set('refs/heads/agent/change', 'head-1')
	mockModule.pushPackageRef.mockImplementationOnce(
		async (input: {
			ref: string
			remoteRef?: string
			delete?: boolean
			onPrePush?: (input: {
				remoteRef: { ref: string; oid: string }
			}) => boolean | Promise<boolean>
		}) => {
			mockModule.refs.set('refs/heads/agent/change', 'head-2')
			const ref = input.remoteRef ?? `refs/heads/${input.ref}`
			const oid = mockModule.refs.get(ref) ?? '0'.repeat(40)
			if (
				input.onPrePush &&
				!(await input.onPrePush({ remoteRef: { ref, oid } }))
			) {
				throw new Error('Push canceled by pre-push callback.')
			}
			mockModule.refs.delete(ref)
		},
	)
	const result = await deletePackageSourceBranch({
		env: { APP_DB: {} } as Env,
		sourceId: 'source-1',
		ownerUserId: 'org-1',
		branch: 'agent/change',
		expectedOid: 'head-1',
	})
	expect(result).toEqual({ keptNewerCommits: true })
	expect(mockModule.refs.get('refs/heads/agent/change')).toBe('head-2')
})

test('does not skip publish reconciliation when finalization checks are not sealed', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'merge-1',
	})
	mockModule.publishedPublishChecksAreCurrent.mockResolvedValueOnce(false)
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	const publish = vi.fn(async ({ beforeFinalize, commit }) => {
		await beforeFinalize()
		return {
			status: 'published' as const,
			previous_commit: 'base-1',
			published_commit: commit,
			manifest: {} as never,
			checks: [],
		} as never
	})
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish,
	})
	expect(publish).toHaveBeenCalledTimes(1)
	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	})
})

test('refreshed merge with newer topic head on top of landed candidate rebuilds instead of reconciling old candidate', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'merge-1',
	})
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-2')
	mockModule.candidate = 'merge-2'
	mockModule.checkSourceRepoCommitAncestry.mockResolvedValueOnce({
		ancestor: 'head-2',
		descendant: 'merge-1',
		result: 'not_ancestor' as never,
		isAncestor: false,
		unknownCommits: [],
	})
	const publish = vi.fn(async ({ beforeFinalize, commit }) => {
		await beforeFinalize()
		return {
			status: 'published' as const,
			previous_commit: 'merge-1',
			published_commit: commit,
			manifest: {} as never,
			checks: [],
		} as never
	})
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			expectedBaseCommit: 'merge-1',
			expectedHeadCommit: 'head-2',
		},
		publish,
	})
	expect(publish).toHaveBeenCalledTimes(1)
	expect(result).toMatchObject({ status: 'merged', merged_commit: 'merge-2' })
})

test('reconcile branch cleanup error re-reads topic ref and reports kept newer commits', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'head-1',
	})
	mockModule.refs.set('refs/heads/main', 'head-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-1')
	mockModule.pushPackageRef.mockImplementationOnce(async () => {
		mockModule.refs.set('refs/heads/agent/change', 'head-2')
		throw new Error('transient network failure')
	})
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish: vi.fn(),
	})
	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'head-1',
		published_commit: 'head-1',
		branch_kept_newer_commits: true,
	})
})

test('retry with refreshed base equal to landed candidate reconciles when candidate contains original head even if topic branch was deleted', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'merge-1',
	})
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	mockModule.refs.delete('refs/heads/agent/change')
	const publish = vi.fn()
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			expectedBaseCommit: 'merge-1',
			expectedHeadCommit: 'head-1',
		},
		publish,
	})
	expect(publish).not.toHaveBeenCalled()
	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'merge-1',
		published_commit: 'merge-1',
	})
	expect(mockModule.refs.has('refs/heads/kody/merge/mr-1')).toBe(false)
})

test('retry with original expectedBaseCommit returns stale when landed candidate does not contain expectedHeadCommit', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'merge-1',
	})
	mockModule.refs.set('refs/heads/main', 'merge-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'merge-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-2')
	mockModule.checkSourceRepoCommitAncestry.mockResolvedValueOnce({
		ancestor: 'head-2',
		descendant: 'merge-1',
		result: 'not_ancestor' as never,
		isAncestor: false,
		unknownCommits: [],
	})
	const publish = vi.fn()
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: {
			...baseRequest,
			expectedBaseCommit: 'base-1',
			expectedHeadCommit: 'head-2',
		},
		publish,
	})
	expect(publish).not.toHaveBeenCalled()
	expect(result).toEqual({
		status: 'stale',
		current_branch_commit: 'head-2',
		current_base_commit: 'merge-1',
	})
	expect(mockModule.refs.get('refs/heads/agent/change')).toBe('head-2')
})

test('unsealed fast-forward landed candidate resumes publish instead of returning stale', async () => {
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: 'org-1',
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'base-1',
	})
	mockModule.refs.set('refs/heads/main', 'head-1')
	mockModule.refs.set('refs/heads/kody/merge/mr-1', 'head-1')
	mockModule.refs.set('refs/heads/agent/change', 'head-1')
	const publish = vi.fn(async ({ beforeFinalize, commit }) => {
		await beforeFinalize()
		return {
			status: 'published' as const,
			previous_commit: 'base-1',
			published_commit: commit,
			manifest: {} as never,
			checks: [],
		} as never
	})
	const result = await runPackageMergeEngine({
		env: { APP_DB: {} } as Env,
		request: baseRequest,
		publish,
	})
	expect(publish).toHaveBeenCalledTimes(1)
	expect(result).toEqual({
		status: 'merged',
		merged_commit: 'head-1',
		published_commit: 'head-1',
	})
})
