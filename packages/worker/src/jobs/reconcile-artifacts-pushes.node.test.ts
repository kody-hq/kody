import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestLineage } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import {
	isReconcileLineage,
	reconciledPushPublishWorkflowCode,
	reconciledPushPublishWorkflowName,
} from './reconciled-push-publish.constants.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'

const mockModule = vi.hoisted(() => ({
	resolveArtifactReconcileHead: vi.fn(),
	dispatchDurableRun: vi.fn(),
	clearExpiredPackageGitWriteMinters: vi.fn(
		async (..._args: Array<unknown>) => {},
	),
	pusherByCommit: new Map<string, string>(),
	pendingApproval: null as {
		pendingCommit: string
		baseCommit: string | null
	} | null,
}))

vi.mock('#worker/package-capabilities/approval-requests-repo.ts', () => ({
	getPendingPackageApprovalRequest: async () => mockModule.pendingApproval,
}))

vi.mock('#worker/package-runtime/package-app-authority.ts', () => ({
	clearExpiredPackageGitWriteMinters: (...args: Array<unknown>) =>
		mockModule.clearExpiredPackageGitWriteMinters(...args),
	findPackageAppPusher: async (input: { commit: string }) =>
		mockModule.pusherByCommit.get(input.commit) ?? null,
}))

vi.mock('#worker/repo/artifacts.ts', () => ({
	resolveArtifactReconcileHead: (...args: Array<unknown>) =>
		mockModule.resolveArtifactReconcileHead(...args),
}))

vi.mock('#mcp/capabilities/durable-escalation.ts', () => ({
	dispatchDurableRun: (...args: Array<unknown>) =>
		mockModule.dispatchDurableRun(...args),
}))

vi.mock('#worker/identity/background-mcp-user.ts', () => ({
	resolveBackgroundMcpUser: async (_db: unknown, userId: string) => ({
		userId,
		username: null,
		personalOrgId: userId,
	}),
}))

const dispatched = {
	kind: 'dispatched',
	handle: { status: 'dispatched', workflow_id: 'wf-1' },
}

const { reconcileArtifactsPushes } =
	await import('#worker/jobs/reconcile-artifacts-pushes.ts')

test('reconcileArtifactsPushes skips plain repo entity_sources', async () => {
	const calls: Array<string> = []
	const env = {
		APP_DB: {
			prepare(query: string) {
				return {
					bind(..._params: Array<unknown>) {
						return {
							async all<T>() {
								if (query.includes('FROM entity_sources')) {
									calls.push('list')
									return {
										results: [
											{
												id: 'source-repo',
												user_id: ownerIdFromStored('user-1'),
												entity_kind: 'repo',
												entity_id: 'repo-1',
												repo_id: 'repo-repo-1',
												published_commit: null,
												indexed_commit: null,
												manifest_path: 'package.json',
												source_root: '/',
												last_external_check_at: null,
												external_check_until: null,
												created_at: '2026-01-01T00:00:00.000Z',
												updated_at: '2026-01-01T00:00:00.000Z',
											},
										],
									} as T
								}
								throw new Error(`Unexpected all: ${query}`)
							},
							async run() {
								if (query.includes('UPDATE entity_sources')) {
									calls.push('update')
								}
								return { meta: { changes: 1 } }
							},
						}
					},
				}
			},
		},
	} as unknown as Env

	const result = await reconcileArtifactsPushes({
		env,
		baseUrl: 'https://kody.test',
		now: new Date('2026-08-04T12:00:00.000Z'),
		batchSize: 10,
		staleAfterMinutes: 0,
		timeBudgetMs: 1000,
	})

	expect(result.checked).toBe(0)
	expect(calls).not.toContain('update')
})

test('reconcileArtifactsPushes skips locked packages without calling publish', async () => {
	const calls: Array<string> = []
	mockModule.dispatchDurableRun.mockReset()
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-new',
	})
	const env = {
		APP_DB: {
			prepare(query: string) {
				return {
					bind(..._params: Array<unknown>) {
						return {
							async all<T>() {
								if (query.includes('FROM entity_sources')) {
									calls.push('list')
									return {
										results: [
											{
												id: 'source-package',
												user_id: ownerIdFromStored('user-1'),
												entity_kind: 'package',
												entity_id: 'pkg-1',
												repo_id: 'repo-pkg-1',
												published_commit: 'commit-old',
												indexed_commit: null,
												manifest_path: 'package.json',
												source_root: '/',
												last_external_check_at: null,
												external_check_until: '2026-08-28T13:00:00.000Z',
												created_at: '2026-01-01T00:00:00.000Z',
												updated_at: '2026-01-01T00:00:00.000Z',
											},
										],
									} as T
								}
								throw new Error(`Unexpected all: ${query}`)
							},
							async first<T>() {
								if (query.includes('locked_at')) {
									calls.push('locked_at')
									return { locked_at: '2026-08-28T12:00:00.000Z' } as T
								}
								throw new Error(`Unexpected first: ${query}`)
							},
							async run() {
								if (query.includes('UPDATE entity_sources')) {
									calls.push('update')
								}
								return { meta: { changes: 1 } }
							},
						}
					},
				}
			},
		},
	} as unknown as Env

	const result = await reconcileArtifactsPushes({
		env,
		baseUrl: 'https://kody.test',
		now: new Date('2026-08-04T12:00:00.000Z'),
		batchSize: 10,
		staleAfterMinutes: 0,
		timeBudgetMs: 1000,
	})

	expect(result.checked).toBe(1)
	expect(result.lockedSkipped).toBe(1)
	expect(result.dispatched).toBe(0)
	expect(calls).toContain('locked_at')
	expect(calls).toContain('update')
	expect(mockModule.dispatchDurableRun).not.toHaveBeenCalled()
})

test('reconcileArtifactsPushes waits on a pending credential-needs request only while its base is still published', async () => {
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-new',
	})
	const env = {
		APP_DB: {
			prepare(query: string) {
				return {
					bind(..._params: Array<unknown>) {
						return {
							async all<T>() {
								if (query.includes('FROM entity_sources')) {
									return {
										results: [
											{
												id: 'source-package',
												user_id: ownerIdFromStored('user-1'),
												entity_kind: 'package',
												entity_id: 'pkg-1',
												repo_id: 'repo-pkg-1',
												published_commit: 'commit-codemod',
												indexed_commit: null,
												manifest_path: 'package.json',
												source_root: '/',
												last_external_check_at: null,
												external_check_until: '2026-08-28T13:00:00.000Z',
												created_at: '2026-01-01T00:00:00.000Z',
												updated_at: '2026-01-01T00:00:00.000Z',
											},
										],
									} as T
								}
								throw new Error(`Unexpected all: ${query}`)
							},
							async first<T>() {
								if (query.includes('locked_at')) {
									return { locked_at: null, kody_id: 'package-one' } as T
								}
								throw new Error(`Unexpected first: ${query}`)
							},
							async run() {
								return { meta: { changes: 1 } }
							},
						}
					},
				}
			},
		},
	} as unknown as Env
	const reconcile = () =>
		reconcileArtifactsPushes({
			env,
			baseUrl: 'https://kody.test',
			now: new Date('2026-08-04T12:00:00.000Z'),
			batchSize: 10,
			staleAfterMinutes: 0,
			timeBudgetMs: 1000,
		})

	mockModule.dispatchDurableRun.mockReset()
	mockModule.pendingApproval = {
		pendingCommit: 'commit-new',
		baseCommit: 'commit-codemod',
	}
	expect((await reconcile()).approvalRequiredSkipped).toBe(1)
	expect(mockModule.dispatchDurableRun).not.toHaveBeenCalled()

	mockModule.pendingApproval = {
		pendingCommit: 'commit-new',
		baseCommit: 'commit-old',
	}
	mockModule.dispatchDurableRun.mockResolvedValueOnce(dispatched)
	expect((await reconcile()).approvalRequiredSkipped).toBe(0)
	expect(mockModule.dispatchDurableRun).toHaveBeenCalledWith(
		expect.objectContaining({ enqueuedCommit: 'commit-new' }),
	)
	mockModule.pendingApproval = null
})

function createPackageSourceEnv(input: {
	externalCheckFailedCommit?: string | null
	externalCheckFailedAt?: string | null
	updates: Array<Array<unknown>>
}) {
	return {
		APP_DB: {
			prepare(query: string) {
				return {
					bind(...params: Array<unknown>) {
						return {
							async all<T>() {
								if (query.includes('FROM entity_sources')) {
									return {
										results: [
											{
												id: 'source-package',
												user_id: ownerIdFromStored('user-1'),
												entity_kind: 'package',
												entity_id: 'pkg-1',
												repo_id: 'repo-pkg-1',
												published_commit: 'commit-old',
												indexed_commit: null,
												manifest_path: 'package.json',
												source_root: '/',
												last_external_check_at: null,
												external_check_until: '2026-08-28T13:00:00.000Z',
												external_check_failed_commit:
													input.externalCheckFailedCommit ?? null,
												external_check_failed_at:
													input.externalCheckFailedAt ?? null,
												created_at: '2026-01-01T00:00:00.000Z',
												updated_at: '2026-01-01T00:00:00.000Z',
											},
										],
									} as T
								}
								throw new Error(`Unexpected all: ${query}`)
							},
							async first<T>() {
								if (query.includes('locked_at')) {
									return { locked_at: null, kody_id: 'package-one' } as T
								}
								throw new Error(`Unexpected first: ${query}`)
							},
							async run() {
								if (query.includes('UPDATE entity_sources')) {
									input.updates.push([query, ...params])
								}
								return { meta: { changes: 1 } }
							},
						}
					},
				}
			},
		},
	} as unknown as Env
}

test('reconcileArtifactsPushes gives up on a source whose HEAD read outlasts the deadline without backing off the HEAD', async () => {
	mockModule.pendingApproval = null
	mockModule.resolveArtifactReconcileHead.mockReturnValueOnce(
		new Promise(() => {}),
	)
	mockModule.dispatchDurableRun.mockReset()
	consoleWarn.mockImplementation(() => {})
	const updates: Array<Array<unknown>> = []
	const startedAt = Date.now()
	const result = await reconcileArtifactsPushes({
		env: createPackageSourceEnv({ updates }),
		baseUrl: 'https://kody.test',
		now: new Date('2026-08-04T12:00:00.000Z'),
		batchSize: 10,
		staleAfterMinutes: 0,
		timeBudgetMs: 1000,
		sourceTimeoutMs: 20,
	})
	expect(Date.now() - startedAt).toBeLessThan(1000)
	expect(result.sourceTimeouts).toBe(1)
	expect(result.errors).toBe(0)
	expect(consoleWarn).toHaveBeenCalledWith(
		'reconcile_artifacts_pushes source failed',
		expect.objectContaining({
			error: expect.stringContaining('deadline'),
		}),
	)
	// Only the cursor moves: a slow read says nothing about the HEAD, so the
	// next tick checks it again.
	expect(updates).toHaveLength(1)
	expect(String(updates[0]?.[0])).toContain('last_external_check_at = ?')
	expect(String(updates[0]?.[0])).not.toContain('external_check_failed_commit')
	expect(mockModule.dispatchDurableRun).not.toHaveBeenCalled()
})

test('reconcileArtifactsPushes dispatches one durable publish run for a pushed HEAD and does not publish in the tick', async () => {
	mockModule.pendingApproval = null
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-new',
	})
	mockModule.dispatchDurableRun.mockReset()
	mockModule.dispatchDurableRun.mockResolvedValue(dispatched)
	const updates: Array<Array<unknown>> = []
	const reconcile = () =>
		reconcileArtifactsPushes({
			env: createPackageSourceEnv({ updates }),
			baseUrl: 'https://kody.test',
			now: new Date('2026-08-04T12:00:00.000Z'),
			batchSize: 10,
			staleAfterMinutes: 0,
			timeBudgetMs: 1000,
		})

	mockModule.pusherByCommit.set('commit-new', 'user-pusher')
	expect((await reconcile()).dispatched).toBe(1)
	const call = mockModule.dispatchDurableRun.mock.calls.at(-1)?.[0] as {
		lineage: RequestLineage
		idempotencyParts: Array<string>
	}
	expect(call).toMatchObject({
		userId: ownerIdFromStored('user-1'),
		workflowName: reconciledPushPublishWorkflowName,
		durableCode: reconciledPushPublishWorkflowCode,
		enqueuedCommit: 'commit-new',
		packageContext: {
			packageId: 'pkg-1',
			kodyId: 'package-one',
			sourceId: 'source-package',
		},
		reconcile: true,
		// A commit pushed again after it was replaced publishes again.
		rerunComplete: true,
		durableParams: {
			source_id: 'source-package',
			package_id: 'pkg-1',
			commit: 'commit-new',
			base_url: 'https://kody.test',
			pusher: 'user-pusher',
		},
	})
	// The engine runs the built-in publish only for this lineage.
	expect(isReconcileLineage(call.lineage)).toBe(true)
	// One run per source and commit: a later tick finds the active run.
	expect(call.idempotencyParts).toEqual([
		reconciledPushPublishWorkflowName,
		'v1',
		'source-package',
		'commit-new',
	])
	// The run settles the source; the tick writes nothing for it.
	expect(updates).toHaveLength(0)

	mockModule.pusherByCommit.clear()
	await reconcile()
	expect(mockModule.dispatchDurableRun).toHaveBeenLastCalledWith(
		expect.objectContaining({
			durableParams: expect.objectContaining({ pusher: null }),
		}),
	)
})

test.each([
	['active_publish', 'activePublishSkipped'],
	['failed_publish', 'failedHeadSkipped'],
] as const)(
	'reconcile counts a %s skip and moves the cursor',
	async (reason, count) => {
		mockModule.resolveArtifactReconcileHead.mockResolvedValue({
			branch: 'main',
			commit: 'commit-new',
		})
		mockModule.dispatchDurableRun.mockReset()
		mockModule.dispatchDurableRun.mockResolvedValueOnce({
			kind: 'skipped',
			reason,
		})
		const updates: Array<Array<unknown>> = []
		const result = await reconcileArtifactsPushes({
			env: createPackageSourceEnv({ updates }),
			baseUrl: 'https://kody.test',
			now: new Date('2026-08-04T12:00:00.000Z'),
		})
		expect(result).toMatchObject({ dispatched: 0, errors: 0, [count]: 1 })
		expect(updates).toHaveLength(1)
		expect(updates[0]?.[0]).toContain('last_external_check_at')
	},
)

test('reconcileArtifactsPushes counts a failed dispatch as an error and moves the cursor', async () => {
	mockModule.pendingApproval = null
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-new',
	})
	mockModule.dispatchDurableRun.mockReset()
	mockModule.dispatchDurableRun.mockResolvedValueOnce({
		kind: 'failed',
		error: new Error('workflow binding unavailable'),
	})
	consoleWarn.mockImplementation(() => {})
	const updates: Array<Array<unknown>> = []
	const result = await reconcileArtifactsPushes({
		env: createPackageSourceEnv({ updates }),
		baseUrl: 'https://kody.test',
		now: new Date('2026-08-04T12:00:00.000Z'),
		batchSize: 10,
		staleAfterMinutes: 0,
		timeBudgetMs: 1000,
	})
	expect(result.errors).toBe(1)
	expect(result.dispatched).toBe(0)
	expect(consoleWarn).toHaveBeenCalledWith(
		'reconcile_artifacts_pushes source failed',
		expect.objectContaining({ error: 'workflow binding unavailable' }),
	)
	expect(updates).toHaveLength(1)
	expect(String(updates[0]?.[0])).not.toContain('external_check_failed_commit')
})

test('reconcileArtifactsPushes skips a failed head until a new head or the retry window', async () => {
	mockModule.pendingApproval = null
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-new',
	})
	const now = new Date('2026-08-04T12:00:00.000Z')
	const reconcile = (env: Env) =>
		reconcileArtifactsPushes({
			env,
			baseUrl: 'https://kody.test',
			now,
			batchSize: 10,
			staleAfterMinutes: 0,
			timeBudgetMs: 1000,
		})

	mockModule.dispatchDurableRun.mockReset()
	mockModule.dispatchDurableRun.mockResolvedValue(dispatched)
	const skipped = await reconcile(
		createPackageSourceEnv({
			updates: [],
			externalCheckFailedCommit: 'commit-new',
			externalCheckFailedAt: '2026-08-04T11:00:00.000Z',
		}),
	)
	expect(skipped.failedHeadSkipped).toBe(1)
	expect(mockModule.dispatchDurableRun).not.toHaveBeenCalled()

	// A different head is dispatched.
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-newer',
	})
	const newHead = await reconcile(
		createPackageSourceEnv({
			updates: [],
			externalCheckFailedCommit: 'commit-new',
			externalCheckFailedAt: '2026-08-04T11:00:00.000Z',
		}),
	)
	expect(newHead.dispatched).toBe(1)

	// So is the same head once the retry window has passed.
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-new',
	})
	const retried = await reconcile(
		createPackageSourceEnv({
			updates: [],
			externalCheckFailedCommit: 'commit-new',
			externalCheckFailedAt: '2026-08-03T12:00:00.000Z',
		}),
	)
	expect(retried.failedHeadSkipped).toBe(0)
	expect(retried.dispatched).toBe(1)
})

test('reconcileArtifactsPushes clears expired write-token minters for an already published HEAD only', async () => {
	mockModule.pendingApproval = null
	const reconcile = () =>
		reconcileArtifactsPushes({
			env: createPackageSourceEnv({ updates: [] }),
			baseUrl: 'https://kody.test',
			now: new Date('2026-08-04T12:00:00.000Z'),
			batchSize: 10,
			staleAfterMinutes: 0,
			timeBudgetMs: 1000,
		})
	const clear = mockModule.clearExpiredPackageGitWriteMinters
	mockModule.dispatchDurableRun.mockReset()
	mockModule.dispatchDurableRun.mockResolvedValue(dispatched)

	// An unchanged HEAD means no expired token pushed anything newer.
	clear.mockClear()
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-old',
	})
	expect((await reconcile()).alreadyPublished).toBe(1)
	expect(clear).toHaveBeenCalledWith(
		expect.objectContaining({
			scope: { orgId: ownerIdFromStored('user-1'), packageId: 'pkg-1' },
		}),
	)

	// A push still awaiting publication keeps every possible pusher.
	clear.mockClear()
	mockModule.resolveArtifactReconcileHead.mockResolvedValue({
		branch: 'main',
		commit: 'commit-new',
	})
	expect((await reconcile()).dispatched).toBe(1)
	expect(clear).not.toHaveBeenCalled()
})
