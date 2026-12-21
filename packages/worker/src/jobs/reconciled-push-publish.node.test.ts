import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { publishedCommitMovedDuringPublishMessage } from '#worker/repo/publish-concurrency-caller-error.ts'

const mockModule = vi.hoisted(() => ({
	publishFromExternalRef: vi.fn(),
	rebuildPublishedPackageArtifactsViaRepoSession: vi.fn(
		async (..._args: Array<unknown>) => ({ rebuiltTargetCount: 0 }),
	),
	settleFailedPublishRebuild: vi.fn(async (..._args: Array<unknown>) => ({
		status: 'restored',
		commit: 'commit-old',
	})),
	clearExpiredPackageGitWriteMinters: vi.fn(
		async (..._args: Array<unknown>) => {},
	),
}))

vi.mock('#worker/package-runtime/package-app-authority.ts', () => ({
	clearExpiredPackageGitWriteMinters: (...args: Array<unknown>) =>
		mockModule.clearExpiredPackageGitWriteMinters(...args),
}))

vi.mock('#mcp/capabilities/repo/package-artifact-rebuild.ts', () => ({
	rebuildPublishedPackageArtifactsViaRepoSession: (...args: Array<unknown>) =>
		mockModule.rebuildPublishedPackageArtifactsViaRepoSession(...args),
}))

vi.mock('#mcp/capabilities/repo/settle-failed-publish-rebuild.ts', () => ({
	settleFailedPublishRebuild: (...args: Array<unknown>) =>
		mockModule.settleFailedPublishRebuild(...args),
}))

vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: () => ({
		publishFromExternalRef: (...args: Array<unknown>) =>
			mockModule.publishFromExternalRef(...args),
	}),
}))

const { backOffReconciledPush, publishReconciledPush, reconciledPushRefusal } =
	await import('./reconciled-push-publish.ts')
const { isReconcileLineage } =
	await import('./reconciled-push-publish.constants.ts')

const userId = ownerIdFromStored('org-1')
const now = new Date('2026-08-04T12:00:00.000Z')
const params = {
	source_id: 'source-package',
	package_id: 'pkg-1',
	commit: 'commit-new',
	base_url: 'https://kody.test',
	pusher: 'user-pusher',
}

function createEnv(updates: Array<Array<unknown>>) {
	return {
		APP_DB: {
			prepare(query: string) {
				return {
					bind(...bound: Array<unknown>) {
						return {
							async run() {
								if (query.includes('UPDATE entity_sources')) {
									updates.push([query, ...bound])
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

test('a reconciled publish runs as the pusher against the pushed commit and settles the source when it publishes', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.clearExpiredPackageGitWriteMinters.mockClear()
	mockModule.publishFromExternalRef.mockResolvedValueOnce({
		status: 'published',
		previous_commit: 'commit-old',
		published_commit: 'commit-new',
	})
	const updates: Array<Array<unknown>> = []
	const result = await publishReconciledPush({
		env: createEnv(updates),
		userId,
		params,
		now,
	})
	expect(result).toEqual({ status: 'published', commit: 'commit-new' })
	expect(mockModule.publishFromExternalRef).toHaveBeenCalledWith({
		sessionId: 'external-reconcile-source-package',
		sourceId: 'source-package',
		userId,
		newCommit: 'commit-new',
		expectedHead: 'commit-new',
		allowForce: false,
		baseUrl: 'https://kody.test',
		requestedByUserId: 'user-pusher',
		reconciledPush: true,
		rebuildPackageArtifacts: false,
		deferBundleCheckToRebuild: true,
	})
	expect(
		mockModule.rebuildPublishedPackageArtifactsViaRepoSession,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-package',
			publishedCommit: 'commit-new',
		}),
	)
	expect(updates).toHaveLength(1)
	const query = String(updates[0]?.[0])
	// The horizon stays open for a newer push; the scan closes it.
	expect(query).not.toContain('external_check_until')
	expect(query).toContain('external_check_failed_commit = ?')
	expect(updates[0]).not.toContain('commit-new')
	expect(mockModule.clearExpiredPackageGitWriteMinters).toHaveBeenCalledWith(
		expect.objectContaining({ scope: { orgId: userId, packageId: 'pkg-1' } }),
	)
})

test('a reconciled publish whose artifact rebuild fails restores the last good commit and backs the head off', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.settleFailedPublishRebuild.mockClear()
	mockModule.publishFromExternalRef.mockResolvedValueOnce({
		status: 'published',
		previous_commit: 'commit-old',
		published_commit: 'commit-new',
	})
	const { UserCodeError } = await import('#worker/user-code-error.ts')
	mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockRejectedValueOnce(
		new UserCodeError('Could not resolve "missing"'),
	)
	const updates: Array<Array<unknown>> = []
	const result = await publishReconciledPush({
		env: createEnv(updates),
		userId,
		params,
		now,
	})
	expect(result).toMatchObject({
		status: 'checks_failed',
		failed_checks: [{ kind: 'bundle', ok: false }],
	})
	expect(mockModule.settleFailedPublishRebuild).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-package',
			failedCommit: 'commit-new',
		}),
	)
	expect(updates[0]).toContain('commit-new')
})

test('a reconciled push over the build limits keeps the whole next step in its failed check', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.publishFromExternalRef.mockResolvedValueOnce({
		status: 'published',
		previous_commit: 'commit-old',
		published_commit: 'commit-new',
	})
	const { UserCodeError } = await import('#worker/user-code-error.ts')
	const { isolatedRunnerResourceLimitAdvice, publishOutsideCloudAdvice } =
		await import('#worker/repo/isolated-runner-limit-message.ts')
	const message = `Package source publish succeeded, but bundle artifact rebuild failed. Failed: { kind "app", artifact "<default>", entry "app/router.ts", bundle "app" }, { kind "app-client", artifact "<default>", entry "app/assets/entry.ts", bundle "app-client" }, { kind "module", artifact ".", entry "src/index.ts", bundle "module" }, { kind "importable-module", artifact ".", entry "src/index.ts", bundle "importable-module" }: The build exceeded the isolated rebuild runner's memory or CPU limits even on its own. ${isolatedRunnerResourceLimitAdvice()} ${publishOutsideCloudAdvice()}.`
	mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockRejectedValueOnce(
		new UserCodeError(message),
	)
	const result = await publishReconciledPush({
		env: createEnv([]),
		userId,
		params,
		now,
	})
	expect(result.failed_checks).toEqual([{ kind: 'bundle', ok: false, message }])
})

test('a reconciled publish whose staging rebuild hits the isolate memory limit on a clean isolate backs off as checks_failed', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockReset()
	mockModule.settleFailedPublishRebuild.mockClear()
	mockModule.publishFromExternalRef.mockResolvedValueOnce({
		status: 'published',
		previous_commit: 'commit-old',
		published_commit: 'commit-new',
	})
	const { UserCodeError } = await import('#worker/user-code-error.ts')
	const { publishComputeLimitMessage } =
		await import('#worker/repo/isolated-runner-limit-message.ts')
	const reset = new Error(
		"Durable Object's isolate exceeded its memory limit and was reset.",
	)
	const message = publishComputeLimitMessage('staging')
	mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockRejectedValueOnce(
		new UserCodeError(message, { cause: reset }),
	)
	const updates: Array<Array<unknown>> = []
	const result = await publishReconciledPush({
		env: createEnv(updates),
		userId,
		params,
		now,
	})
	expect(mockModule.settleFailedPublishRebuild).toHaveBeenCalledTimes(1)
	expect(result.status).toBe('checks_failed')
	expect(result.failed_checks).toEqual([{ kind: 'bundle', ok: false, message }])
	expect(String(updates[0]?.[0])).toContain('external_check_failed_commit = ?')
})

test('a reconciled publish whose checks fail records the failed head and keeps every possible pusher', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.clearExpiredPackageGitWriteMinters.mockClear()
	mockModule.publishFromExternalRef.mockResolvedValueOnce({
		status: 'checks_failed',
		failed_checks: [
			{
				kind: 'dependencies',
				ok: false,
				message: 'saved dependency manifest would not load',
				failureOrigin: 'platform',
			},
		],
	})
	const updates: Array<Array<unknown>> = []
	const result = await publishReconciledPush({
		env: createEnv(updates),
		userId,
		params: { ...params, pusher: null },
		now,
	})
	expect(result.status).toBe('checks_failed')
	expect(result.failed_checks).toEqual([
		{
			kind: 'dependencies',
			ok: false,
			message: 'saved dependency manifest would not load',
			failureOrigin: 'platform',
		},
	])
	expect(mockModule.publishFromExternalRef).toHaveBeenCalledWith(
		expect.objectContaining({ requestedByUserId: null }),
	)
	const query = String(updates[0]?.[0])
	expect(query).toContain('external_check_failed_commit = ?')
	expect(query).not.toContain('external_check_until')
	expect(updates[0]).toContain('commit-new')
	expect(mockModule.clearExpiredPackageGitWriteMinters).not.toHaveBeenCalled()
})

test('a reconciled publish that is refused for another reason only moves the cursor', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.publishFromExternalRef.mockResolvedValueOnce({
		status: 'not_fast_forward',
	})
	const updates: Array<Array<unknown>> = []
	await publishReconciledPush({ env: createEnv(updates), userId, params, now })
	const query = String(updates[0]?.[0])
	expect(query).toContain('last_external_check_at = ?')
	expect(query).not.toContain('external_check_failed_commit')
	expect(query).not.toContain('external_check_until')
})

test('a reconciled publish that loses the published-commit race reports superseded and reopens the reconcile horizon', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.clearExpiredPackageGitWriteMinters.mockClear()
	// What the RepoSession RPC hands back: a plain Error that kept its name.
	const rpcError = new Error(publishedCommitMovedDuringPublishMessage)
	rpcError.name = 'PublishSupersededError'
	mockModule.publishFromExternalRef.mockRejectedValueOnce(rpcError)
	const updates: Array<Array<unknown>> = []
	const result = await publishReconciledPush({
		env: createEnv(updates),
		userId,
		params,
		now,
	})
	expect(result).toEqual({
		status: 'superseded',
		commit: 'commit-new',
		message: publishedCommitMovedDuringPublishMessage,
	})
	expect(reconciledPushRefusal(result)).toEqual({
		reason: `Publishing pushed commit commit-new returned superseded: ${publishedCommitMovedDuringPublishMessage}`,
		platform: false,
	})
	const queries = updates.map((update) => String(update[0]))
	expect(
		queries.some((query) => query.includes('external_check_until = CASE')),
	).toBe(true)
	expect(
		queries.some((query) => query.includes('external_check_failed_commit')),
	).toBe(false)
	expect(
		queries.some((query) => query.includes('last_external_check_at = ?')),
	).toBe(false)
	expect(mockModule.clearExpiredPackageGitWriteMinters).not.toHaveBeenCalled()
})

test.each(['package-checks', 'finalize'] as const)(
	'a reconciled publish whose %s step runs out of compute fails as the owner, off Sentry',
	async (step) => {
		mockModule.publishFromExternalRef.mockReset()
		const { publishComputeLimitMessage } =
			await import('#worker/repo/isolated-runner-limit-message.ts')
		const { filterUserCodeErrorSentryEvent } =
			await import('#worker/sentry-options.ts')
		const message = publishComputeLimitMessage(step)
		mockModule.publishFromExternalRef.mockRejectedValueOnce(new Error(message))
		const failure = await publishReconciledPush({
			env: createEnv([]),
			userId,
			params,
			now,
		}).catch((caught: unknown) => caught)
		expect(failure).toMatchObject({ name: 'UserCodeError', message })
		expect(
			filterUserCodeErrorSentryEvent(
				{ type: undefined },
				{
					originalException: failure,
				},
			),
		).toBeNull()
	},
)

test.each([
	["Durable Object's isolate exceeded its memory limit and was reset."],
	// The clone refuses oversized repos before inflating, so a reset there is
	// Kody's to fix, even with the clone's compute limit copy.
	['clone'],
])(
	'a reconciled publish whose isolate resets (%s) still reports',
	async (resetOrStep) => {
		mockModule.publishFromExternalRef.mockReset()
		const { filterUserCodeErrorSentryEvent } =
			await import('#worker/sentry-options.ts')
		const { publishComputeLimitMessage } =
			await import('#worker/repo/isolated-runner-limit-message.ts')
		const reset = new Error(
			resetOrStep === 'clone'
				? publishComputeLimitMessage('clone')
				: resetOrStep,
		)
		mockModule.publishFromExternalRef.mockRejectedValueOnce(reset)
		const failure = await publishReconciledPush({
			env: createEnv([]),
			userId,
			params,
			now,
		}).catch((caught: unknown) => caught)
		expect(failure).toBe(reset)
		const event = { type: undefined }
		expect(
			filterUserCodeErrorSentryEvent(event, { originalException: failure }),
		).toBe(event)
	},
)

test('a reconciled publish that fails for another reason still throws', async () => {
	mockModule.publishFromExternalRef.mockReset()
	mockModule.publishFromExternalRef.mockRejectedValueOnce(
		new Error('artifacts unavailable'),
	)
	const updates: Array<Array<unknown>> = []
	await expect(
		publishReconciledPush({ env: createEnv(updates), userId, params, now }),
	).rejects.toThrow('artifacts unavailable')
	expect(updates).toHaveLength(0)
})

test('a reconciled publish run that died backs its head off without leaving the reconcile set', async () => {
	const updates: Array<Array<unknown>> = []
	await backOffReconciledPush({ env: createEnv(updates), userId, params, now })
	expect(updates).toHaveLength(1)
	const query = String(updates[0]?.[0])
	expect(query).toContain('external_check_failed_commit = ?')
	expect(query).not.toContain('external_check_until')
	expect(updates[0]).toContain('commit-new')
})

test('only the reconcile job lineage passes for the built-in publish run', () => {
	const reconcile = {
		actor: null,
		attribution: {
			kind: 'automation' as const,
			source: 'event' as const,
			sourceId: 'artifacts-reconcile',
		},
		credential: {
			kind: 'platform-event' as const,
			id: 'artifacts-reconcile',
			orgId: userId,
			scopes: null,
		},
	}
	expect(isReconcileLineage(reconcile)).toBe(true)
	expect(
		isReconcileLineage({
			...reconcile,
			attribution: { ...reconcile.attribution, sourceId: 'follow' },
		}),
	).toBe(false)
	expect(
		isReconcileLineage({
			...reconcile,
			credential: { ...reconcile.credential, kind: 'session' },
		}),
	).toBe(false)
})
