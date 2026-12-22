import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { WorkflowStep } from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import { expect, test, vi } from 'vitest'
import type { ErrorEvent } from '@sentry/cloudflare'
import type * as RunKodyRegistry from '#mcp/run-kody-registry.ts'
import type * as RunRecordsServiceModule from '#worker/run-records/service.ts'
import type { WorkflowProjectionUpsertInput } from '#worker/run-records/service.ts'
import {
	createPublishBuild,
	getPublishBuild,
	sealPublishBuild,
} from '#worker/publish-offload/store.ts'
import { publishBuilderVersion } from '#worker/publish-offload/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { RepoSession } from '#worker/repo/repo-session-do.ts'
import {
	createDurableObjectState,
	createExternalClone,
} from '#worker/test-support/repo-session-do.ts'
import { sessionRequestLineage } from '#worker/test-support/request-context.ts'
import { filterSentryEvent } from '#worker/sentry-options.ts'
import { durablePublishWorkflowCode } from './durable-publish-result.ts'
import {
	DynamicCallableWorkflowBase,
	createDynamicCallableWorkflow,
	type DynamicCallableWorkflowPayload,
} from './package-workflows.ts'
import {
	packageWorkflowsInvocationMocks as invocationMocks,
	packageWorkflowsRunRecordMocks as runRecordMocks,
	createStatefulWorkflowBinding,
	createWorkflowRunsDatabase,
} from '#worker/test-support/package-workflows.ts'

vi.mock('#mcp/run-kody-registry.ts', () => ({
	runModuleWithRegistry: (
		...args: Parameters<typeof RunKodyRegistry.runModuleWithRegistry>
	) => invocationMocks.runModuleWithRegistry(...args),
}))

vi.mock('#worker/identity/background-mcp-user.ts', () => ({
	resolveBackgroundMcpUser: async (_db: D1Database, userId: string) => ({
		userId,
		email: `${userId}@example.com`,
		username: userId,
		displayName: userId,
	}),
}))

vi.mock('#worker/run-records/service.ts', () => ({
	findCompetingPackagePublishes: async () => [],
	beginRunRecord: (
		...args: Parameters<typeof RunRecordsServiceModule.beginRunRecord>
	) => runRecordMocks.beginRunRecord(...args),
	finishRunRecord: (
		...args: Parameters<typeof RunRecordsServiceModule.finishRunRecord>
	) => runRecordMocks.finishRunRecord(...args),
	closeStoppedWorkflowAttemptRuns: (
		...args: Parameters<
			typeof RunRecordsServiceModule.closeStoppedWorkflowAttemptRuns
		>
	) => runRecordMocks.closeStoppedWorkflowAttemptRuns(...args),
	ensureRunRecordStarted: () => runRecordMocks.ensureRunRecordStarted(),
	readWorkflowStepExternalWrites: (input: {
		workflowId: string
		runId: string | null
	}) => runRecordMocks.readWorkflowStepExternalWrites(input),
	updateRunErrorTriage: vi.fn(async () => ({ ok: true as const, run: {} })),
	upsertWorkflowProjection: (...args: Array<unknown>) =>
		runRecordMocks.upsertWorkflowProjection(
			...(args as [
				{
					env: Env
					userId: string
					projection: WorkflowProjectionUpsertInput
				},
			]),
		),
	getWorkflowProjection: (...args: Array<unknown>) =>
		runRecordMocks.getWorkflowProjection(
			...(args as [{ env: Env; userId: string; id: string }]),
		),
	findWorkflowProjectionByIdempotencyKey: (...args: Array<unknown>) =>
		runRecordMocks.findWorkflowProjectionByIdempotencyKey(
			...(args as [
				{
					env: Env
					userId: string
					idempotencyKey: string
					bindingName?: string | null
				},
			]),
		),
	listWorkflowProjections: (...args: Array<unknown>) =>
		runRecordMocks.listWorkflowProjections(
			...(args as [
				{
					env: Env
					userId: string
					limit?: number | null
					cursor?: string | null
					status?: string | null
					bindingName?: string | null
				},
			]),
		),
	countActiveWorkflowProjections: (...args: Array<unknown>) =>
		runRecordMocks.countActiveWorkflowProjections(
			...(args as [{ env: Env; userId: string }]),
		),
	reserveWorkflowProjectionSlot: (...args: Array<unknown>) =>
		runRecordMocks.reserveWorkflowProjectionSlot(
			...(args as [
				{
					env: Env
					userId: string
					projection: WorkflowProjectionUpsertInput
				},
			]),
		),
	deleteWorkflowProjectionIfCreating: (...args: Array<unknown>) =>
		runRecordMocks.deleteWorkflowProjectionIfCreating(
			...(args as [{ env: Env; userId: string; id: string }]),
		),
}))

function createWorkflowEnv(
	binding: { workflow: Workflow },
	db = createWorkflowRunsDatabase(),
) {
	return {
		APP_DB: db,
		DYNAMIC_CALLABLE_WORKFLOWS: binding.workflow,
		APP_BASE_URL: 'https://app.example.com',
		RUN_LOG: {} as DurableObjectNamespace,
		REPO_SESSION_BLOBS: { put: vi.fn() },
	} as unknown as Env
}

function createRetryingStep() {
	const attempts = new Map<string, number>()
	const step = {
		sleepUntil: vi.fn(),
		do: vi.fn(
			async (
				name: string,
				config: { retries?: { limit: number } },
				callback: (ctx?: { attempt: number }) => unknown,
			) => {
				const limit = config.retries?.limit ?? 0
				for (let attempt = 1; ; attempt++) {
					attempts.set(name, attempt)
					try {
						return await callback({ attempt })
					} catch (error) {
						const terminal =
							error instanceof Error &&
							(error.name === 'NonRetryableError' ||
								error.message.startsWith('NonRetryableError'))
						if (terminal || attempt > limit) throw error
					}
				}
			},
		),
	} as unknown as WorkflowStep
	return { step, attempts }
}

function sentryEventFor(error: Error) {
	const event = {
		exception: { values: [{ type: error.name, value: error.message }] },
	} as ErrorEvent
	return filterSentryEvent(event, { originalException: error })
}

test.each([
	['cli', 'not from a build context or provider', true],
	['context', 'assets were not sealed', false],
] as const)(
	'a durable publish keeps a sealed build intact after clone verification fails (%s)',
	async (origin, message, owner) => {
		const commit = 'a'.repeat(40)
		runRecordMocks.resetProjections()
		const binding = createStatefulWorkflowBinding()
		const env = createWorkflowEnv(
			binding,
			createWorkflowRunsDatabase({ publishedCommit: 'b'.repeat(40) }),
		)
		const { step, attempts } = createRetryingStep()
		const invoke = invocationMocks.runModuleWithRegistry
		const source = await getEntitySourceById(env.APP_DB, 'source-1')
		if (!source) throw new Error('Expected an entity source.')
		const { buildId } = await createPublishBuild({
			db: env.APP_DB,
			packageId: 'pkg-1',
			sourceId: source.id,
			ownerUserId: 'user-1',
			requesterUserId: 'user-1',
			orgId: 'org-1',
			commit,
			origin,
		})
		const values = new Map<string, string>()
		env.REPO_SESSION_BLOBS = {
			put: async (key: string, value: string) => values.set(key, value),
			get: async (key: string) =>
				values.has(key) ? { text: async () => values.get(key) } : null,
		} as unknown as R2Bucket
		using flags = vi.spyOn(
			await import('#worker/publish-offload/flag.ts'),
			'buildProvidersEnabled',
		)
		flags.mockResolvedValue(true)
		using repo = vi.spyOn(
			await import('#worker/repo/artifacts.ts'),
			'resolveArtifactSourceRepo',
		)
		repo.mockResolvedValue({
			info: async () => ({
				defaultBranch: 'main',
				remote: 'https://git.example.test/source.git',
			}),
			createToken: async () => ({ plaintext: 'test-token' }),
		} as never)
		using clone = vi.spyOn(
			await import('#worker/repo/external-publish-clone.ts'),
			'cloneExternalPublishWorkspace',
		)
		clone.mockResolvedValue({
			...createExternalClone(commit),
			collectFiles: async () => ({
				files: {
					'package.json': JSON.stringify({
						scripts: { 'kody:build-assets': 'vite build' },
						kody: { app: { assets: 'dist' } },
					}),
				},
				ignoredPaths: [],
			}),
		} as never)
		await sealPublishBuild({
			db: env.APP_DB,
			bucket: env.REPO_SESSION_BLOBS,
			buildId,
			document: {
				builderVersion: publishBuilderVersion,
				commit,
				files: [],
				targets: [],
			},
		})
		const sealedBuild = await getPublishBuild(env.APP_DB, buildId)
		expect(sealedBuild?.status).toBe('sealed')
		const userId = ownerIdFromStored('user-1')
		const created = await createDynamicCallableWorkflow({
			env,
			userId,
			lineage: sessionRequestLineage('user-1'),
			packageContext: {
				packageId: 'pkg-1',
				kodyId: 'shade-automation',
				sourceId: source.id,
			},
			body: {
				code: durablePublishWorkflowCode,
				workflowName: 'packagePublishExternalPush',
				runAt: '2026-05-03T12:34:56.000Z',
				idempotencyKey: 'publish-clone',
				params: { publish_build_id: buildId },
			},
		})
		const queued = binding.instances.get(created.id)
		if (!queued?.params) throw new Error('Expected queued workflow payload.')
		const session = new RepoSession(createDurableObjectState(), env)
		invoke.mockImplementation(async (_env, _context, _code, publishParams) => {
			expect(publishParams).toMatchObject({ publish_build_id: buildId })
			try {
				await session.runIsolatedExternalRefClone({
					userId: ownerIdFromStored('user-1'),
					source,
					commit,
					expectedHead: commit,
					previousCommit: source.published_commit,
					uploadedBuildId: buildId,
				})
			} catch (error) {
				if (!(error instanceof Error)) throw error
				const capabilityError = new Error(
					`Failed while checking and recording the source commit: ${error.message}`,
					{
						cause: Object.assign(new Error(error.message), {
							name: error.name,
						}),
					},
				)
				return {
					result: undefined,
					error: capabilityError.message,
					capabilityError,
					logs: [],
				}
			}
			return { result: { status: 'published' }, logs: [] }
		})
		try {
			const workflow = new DynamicCallableWorkflowBase(
				{ waitUntil: vi.fn() } as unknown as ExecutionContext,
				env,
			)
			const failure: unknown = await workflow
				.run(
					{
						payload: {
							...(queued.params as DynamicCallableWorkflowPayload),
							enqueuedCommit: commit,
						},
						timestamp: new Date(),
						instanceId: created.id,
						workflowName: 'dynamic-callable-workflow',
					},
					step,
				)
				.catch((error: unknown) => error)
			expect(failure).toBeInstanceOf(Error)
			if (!(failure instanceof Error))
				throw new Error('Expected publish failure.')
			expect(failure instanceof NonRetryableError).toBe(owner)
			expect(sentryEventFor(failure) === null).toBe(owner)
			expect(attempts.get('execute inline workflow code')).toBe(owner ? 1 : 4)
			expect(clone).toHaveBeenCalledTimes(owner ? 1 : 4)
			expect(
				runRecordMocks
					.listForUser('user-1')
					.find((row) => row.id === created.id)?.lastError,
			).toContain(message)
			expect(await getPublishBuild(env.APP_DB, buildId)).toEqual(sealedBuild)
		} finally {
			invoke.mockReset()
		}
	},
)
