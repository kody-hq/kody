import {
	ownerIdFromStored,
	personIdFromStored,
	brandPersonKeyedOwner,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import * as registryModule from '#mcp/capabilities/registry.ts'
import { buildCapabilityRegistry } from '#mcp/capabilities/build-capability-registry.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import * as moduleGraph from '#worker/package-runtime/module-graph.ts'
import {
	buildKodyFns,
	buildKodyToolContext,
	createWorkflowTools,
	credentialNeedsEntryPackageIds,
	executeBundleTimeoutMs,
	runModuleWithRegistry,
} from './run-kody-registry.ts'
import {
	McpCallerError,
	isMcpCallerError,
} from '#worker/errors/caller-error.ts'
import {
	executeBundleResourceLimitMessage,
	executeLocallyCommand,
} from '#mcp/execute-bundle-limit-messages.ts'
import { addInProcessExecuteBundleIsolates } from '#worker/test-support/execute-bundle-isolates.ts'
import { durableObjectIsolateMemoryResetMessage } from '#worker/sentry-options.ts'
import * as runRecords from '#worker/run-records/service.ts'
import * as mcpExecutor from '#mcp/executor.ts'
import * as mcpHubClient from '#worker/mcp-client/hub-client.ts'
import { kodyMcpUnlistedToolDispatchName } from '#mcp/kody-mcp-unlisted-tool.ts'
import * as hostnameLookup from '#worker/package-app-custom-hostnames/lookup.ts'
import * as packageAppProfileHost from '#worker/package-app-profile-host.ts'
import * as executeInterpretable from '#mcp/execute-interpretable.ts'
import { createStableDynamicWorkerId } from '#mcp/dynamic-worker-id.ts'
import { createDynamicWorkerCompatibilityOptions } from '#worker/dynamic-worker-compatibility.ts'
import { PackageSecretMountError } from '#worker/secrets/package-access.ts'
import { secretAuthorityArgName } from '#worker/secrets/secret-authority.ts'
import * as credentialDoor from '#worker/credentials/resolve-credential.ts'
import type { JobRecord } from '#worker/jobs/types.ts'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import {
	createFakeRunLogNamespace,
	createJobMutationDatabase,
	createJobMutationKv,
	createRunKodyRegistryTestEnv,
	createJobRow,
} from '#worker/test-support/run-kody-registry.ts'

vi.mock('#worker/package-runtime/module-graph.ts', async () => {
	const actual = await vi.importActual<typeof moduleGraph>(
		'#worker/package-runtime/module-graph.ts',
	)
	return {
		...actual,
		buildKodyModuleBundle: vi.fn(async () => ({
			mainModule: 'entry.js',
			modules: {
				'entry.js':
					'export default async function main(input = {}) { return input }',
			},
		})),
	}
})

/**
 * `REPO_SESSION` stand-in: every `get` is a separate isolate whose input
 * crosses a structured-clone boundary like Durable Object RPC.
 */
function envWithBundleIsolate(
	isolate?: Parameters<typeof addInProcessExecuteBundleIsolates>[1],
) {
	const env = {} as Env
	return { env, ...addInProcessExecuteBundleIsolates(env, isolate) }
}

type ProviderFns = Record<string, (args: unknown) => Promise<unknown>>

function requireFn<Fn>(fns: Record<string, Fn>, name: string): Fn {
	const fn = fns[name]
	if (!fn) throw new Error(`Expected kody function "${name}"`)
	return fn
}
type Providers = Array<{ fns: ProviderFns }>
type CapabilityRegistry = Awaited<
	ReturnType<typeof registryModule.getCapabilityRegistryForContext>
>

const emptyRegistry = {
	capabilityDomains: [],
	capabilityDomainDescriptionsByName: {} as Record<string, string>,
	capabilityHandlers: {},
	capabilityList: [],
	capabilityMap: {},
	capabilitySpecs: {},
	capabilityToolDescriptors: {},
} as CapabilityRegistry

function registryWith(capability: {
	name: string
	domain: string
	description: string
	readOnly: boolean
	idempotent: boolean
	inputSchema: Record<string, unknown>
	outputSchema: Record<string, unknown>
	handler: (args: Record<string, unknown>) => Promise<unknown>
}) {
	const entry = { keywords: [], destructive: false, ...capability }
	return {
		...emptyRegistry,
		capabilityList: [entry],
		capabilityMap: { [entry.name]: entry },
		capabilityToolDescriptors: {
			[entry.name]: {
				description: entry.description,
				inputSchema: entry.inputSchema,
				outputSchema: entry.outputSchema,
			},
		},
	} as unknown as CapabilityRegistry
}

const secretSetRegistry = (
	name = 'secretSet',
	handler: Parameters<typeof registryWith>[0]['handler'] = async (args) => ({
		name: args.name,
	}),
) =>
	registryWith({
		name,
		domain: 'secrets',
		description: 'Store a secret.',
		readOnly: false,
		idempotent: false,
		inputSchema:
			name === 'secretSetMany'
				? { type: 'object', required: ['secrets'] }
				: {
						type: 'object',
						properties: { name: { type: 'string' }, value: { type: 'string' } },
						required: ['name', 'value'],
					},
		outputSchema: { type: 'object', properties: { name: { type: 'string' } } },
		handler,
	})

const meCaller = () =>
	createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://app.example.com',
		user: {
			userId: personIdFromStored('user-1'),
			email: 'me@example.com',
			displayName: 'Me',
		},
		storageContext: null,
	})

// Runs resolve each run package's app location; these fixtures have no saved
// package rows unless a test says so.
beforeEach(() => {
	vi.spyOn(hostnameLookup, 'listPackageAppLocationRows').mockResolvedValue([])
})

function mockExecutor(
	respond: (providers: Providers) => unknown | Promise<unknown> = async () => ({
		result: 'ok',
		logs: [],
	}),
) {
	const calls: Array<{
		source: string
		providers: Providers
		invocation: unknown
		input: Parameters<typeof mcpExecutor.createExecuteExecutor>[0]
	}> = []
	const spy = vi.spyOn(mcpExecutor, 'createExecuteExecutor').mockImplementation(
		(input) =>
			({
				async execute(
					source: unknown,
					providers: Providers,
					invocation?: unknown,
				) {
					calls.push({ source: String(source), providers, invocation, input })
					return await respond(providers)
				},
			}) as never,
	)
	return { spy, calls, fns: () => calls.at(-1)!.providers[0]!.fns }
}

function createWorkflowEnv(savedPackageRow: Record<string, unknown> | null) {
	const created: Array<WorkflowInstanceCreateOptions<unknown>> = []
	const workflowEnv = {
		APP_DB: {
			prepare(query: string) {
				return {
					bind() {
						return {
							async first() {
								if (query.includes('COUNT(*) AS count')) return { count: 0 }
								if (query.includes('FROM saved_packages')) {
									return savedPackageRow
								}
								return null
							},
							async all() {
								throw new Error(`Unsupported all query: ${query}`)
							},
							async run() {
								throw new Error(`Unsupported run query: ${query}`)
							},
						}
					},
				}
			},
		} as unknown as D1Database,
		RUN_LOG: createFakeRunLogNamespace().namespace,
		DYNAMIC_CALLABLE_WORKFLOWS: {
			get: async () => {
				throw new Error('not found')
			},
			create: async (options?: WorkflowInstanceCreateOptions<unknown>) => {
				if (!options) throw new Error('missing options')
				created.push(options)
				return {
					id: options.id ?? 'generated',
					status: async () => ({ status: 'queued' }),
				} as WorkflowInstance
			},
			createBatch: async () => {
				throw new Error('createBatch is not supported in this test')
			},
			deleteBatch: async () => {
				throw new Error('deleteBatch is not supported in this test')
			},
		} as Workflow<unknown>,
	} as Env
	return { workflowEnv, created }
}

test('buildKodyToolContext forwards localExecuteHop to capability handlers only when set', async () => {
	silenceIncidentalRuntimeWarnings()
	const registry = buildCapabilityRegistry([
		{
			name: 'meta',
			description: 'Meta capabilities',
			capabilities: [
				defineDomainCapability('meta', {
					name: 'hopProbe',
					orgPermission: 'none',
					contextRuns: 'deny',
					description: 'Report the local execute hop flag',
					readOnly: true,
					idempotent: true,
					inputSchema: { type: 'object', properties: {} },
					handler: async (_args, ctx) => ({
						localExecuteHop: ctx.localExecuteHop ?? null,
					}),
				}),
			],
		},
	])
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored('user-1'),
			email: 'user@example.com',
			displayName: 'user',
			roles: ['user'],
		},
	})
	const hop = await buildKodyToolContext({} as Env, callerContext, {
		capabilityRegistry: registry,
		localExecuteHop: true,
	})
	await expect(requireFn(hop.tools, 'hopProbe')({})).resolves.toEqual({
		localExecuteHop: true,
	})
	const direct = await buildKodyToolContext({} as Env, callerContext, {
		capabilityRegistry: registry,
	})
	await expect(requireFn(direct.tools, 'hopProbe')({})).resolves.toEqual({
		localExecuteHop: null,
	})
})

test('a kody.mcp call for a tool the saved list lacks refreshes the server once, then calls the tool or says it is unknown', async () => {
	silenceIncidentalRuntimeWarnings()
	const homeTool = (toolName: string) =>
		defineDomainCapability('meta', {
			name: `mcp:home:${toolName}`,
			orgPermission: 'none',
			contextRuns: 'allow',
			description: `Home ${toolName}`,
			source: 'mcp-server',
			mcpServer: {
				serverId: 'server-home',
				serverName: 'Home',
				kodyName: 'home',
				mcpToolName: toolName,
				toolName,
			},
			inputSchema: { type: 'object', properties: {} },
			handler: async (args) => ({ toolName, args }),
		})
	const registryWith = (...toolNames: Array<string>) =>
		buildCapabilityRegistry([
			{
				name: 'meta',
				description: 'Meta capabilities',
				capabilities: toolNames.map(homeTool),
			},
		])
	const refreshes: Array<string> = []
	let refreshState = 'ready'
	vi.spyOn(mcpHubClient, 'createMcpClientHubClient').mockReturnValue({
		refreshServer: async (input: { serverId: string }) => {
			refreshes.push(input.serverId)
			return { state: refreshState, toolCount: 2, error: null }
		},
	} as unknown as ReturnType<typeof mcpHubClient.createMcpClientHubClient>)
	// The registry Kody reads after the refresh has the server's new tool.
	const reads = vi
		.spyOn(registryModule, 'getCapabilityRegistryForContext')
		.mockResolvedValue(registryWith('set_pin', 'new_tool'))
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored('user-1'),
			email: 'user@example.com',
			displayName: 'user',
			roles: ['user'],
		},
	})
	const { tools, mcpServers } = await buildKodyToolContext(
		{} as Env,
		callerContext,
		{ capabilityRegistry: registryWith('set_pin') },
	)
	expect(mcpServers[0]?.capabilities.map((entry) => entry.name)).toEqual([
		'set_pin',
	])
	const unlisted = requireFn(tools, kodyMcpUnlistedToolDispatchName)

	await expect(
		unlisted({ server: 'home', tool: 'new_tool', args: { volume: 3 } }),
	).resolves.toEqual({ toolName: 'new_tool', args: { volume: 3 } })
	expect(refreshes).toEqual(['server-home'])
	expect(reads).toHaveBeenCalledTimes(1)

	// The run's list is still the old one, so the next call lands here too.
	// It reuses what the refresh found.
	await expect(
		unlisted({ server: 'home', tool: 'new_tool', args: {} }),
	).resolves.toEqual({ toolName: 'new_tool', args: {} })
	expect(refreshes).toEqual(['server-home'])

	// Still unknown after one refresh: one error naming the fresh list.
	await expect(
		unlisted({ server: 'home', tool: 'nope', args: {} }),
	).rejects.toThrow(
		'Unknown MCP tool "nope" for MCP server "home". Available capabilities: "new_tool", "set_pin".',
	)
	expect(refreshes).toEqual(['server-home', 'server-home'])

	// A server that cannot be refreshed keeps the list Kody had.
	refreshState = 'error'
	await expect(
		unlisted({ server: 'home', tool: 'later_tool', args: {} }),
	).rejects.toThrow('Available capabilities: "new_tool", "set_pin".')
	expect(reads).toHaveBeenCalledTimes(2)

	// An unknown server is never refreshed.
	await expect(
		unlisted({ server: 'garage', tool: 'open', args: {} }),
	).rejects.toThrow('Unknown MCP tool "open" for MCP server "garage"')
	expect(refreshes).toHaveLength(3)
})

test('buildKodyFns rejects role-gated capabilities even when passed an unfiltered registry', async () => {
	// The stub Env has no MCP server storage, so metadata loading warns
	// 'mcp-server-refs-load-failed' before degrading to "no MCP servers".
	silenceIncidentalRuntimeWarnings()
	const registry = buildCapabilityRegistry([
		{
			name: 'admin',
			description: 'Admin capabilities',
			capabilities: [
				defineDomainCapability('admin', {
					name: 'adminUserList',
					orgPermission: 'none',
					contextRuns: 'deny',
					description: 'List admin user account metadata',
					readOnly: true,
					idempotent: true,
					requiredRole: 'admin',
					inputSchema: { type: 'object', properties: {} },
					handler: async () => ({ ok: true }),
				}),
			],
		},
	])
	const tools = await buildKodyFns(
		{} as Env,
		createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored('user-1'),
				email: 'user@example.com',
				displayName: 'user',
				roles: ['user'],
			},
		}),
		{ capabilityRegistry: registry },
	)

	await expect(requireFn(tools, 'adminUserList')({})).rejects.toThrow(
		'MCP user lacks required role "admin" for capability "adminUserList".',
	)
})

test('package workflow tools create instances from package context and honor caller overrides in runModuleWithRegistry', async () => {
	silenceIncidentalRuntimeWarnings()
	const { workflowEnv, created } = createWorkflowEnv({
		id: 'pkg-1',
		user_id: ownerIdFromStored('user-1'),
		name: 'Shade automation',
		kody_id: 'shade-automation',
		description: 'Shade automation package',
		tags_json: '[]',
		search_text: null,
		source_id: 'source-1',
		has_app: 0,
		created_at: '2026-05-03T00:00:00.000Z',
		updated_at: '2026-05-03T00:00:00.000Z',
	})
	const packageContext = {
		packageId: 'pkg-1',
		kodyId: 'shade-automation',
		sourceId: 'source-1',
	}
	const workflowTools = createWorkflowTools({
		env: workflowEnv,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://app.example.com',
			user: {
				userId: personIdFromStored('user-1'),
				email: 'me@example.com',
				displayName: 'Me',
			},
			storageContext: null,
			repoContext: null,
		}),
		packageContext,
	})

	const result = await workflowTools?.create({
		workflowName: 'shade-event',
		exportName: './run-event',
		runAt: '2026-05-03T12:00:00.000Z',
		idempotencyKey: 'event-key',
		params: { eventId: 'event-1' },
	})
	expect(result).toMatchObject({
		ok: true,
		workflow_name: 'shade-event',
		export_name: './run-event',
		run_at: '2026-05-03T12:00:00.000Z',
	})
	expect(created).toHaveLength(1)
	expect(created[0]?.params).toEqual(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			packageId: 'pkg-1',
			kodyId: 'shade-automation',
			sourceId: 'source-1',
			workflowName: 'shade-event',
			params: { eventId: 'event-1' },
		}),
	)

	const customWorkflowTools = {
		create: vi.fn(async () => ({ ok: true, id: 'custom-workflow' })),
	}
	const executor = mockExecutor()
	await runModuleWithRegistry(
		{} as Env,
		meCaller(),
		`import { workflows } from 'kody:runtime'
export default async function run() {
	await workflows.create({
		workflowName: 'shade-event',
		exportName: './run-event',
		runAt: '2026-05-03T12:00:00.000Z',
		idempotencyKey: 'event-key',
	})
}`,
		undefined,
		{ packageContext, workflowTools: customWorkflowTools },
	)
	await expect(
		requireFn(
			executor.fns(),
			'packageWorkflowCreate',
		)({
			workflowName: 'custom',
		}),
	).resolves.toEqual({ ok: true, id: 'custom-workflow' })
	expect(customWorkflowTools.create).toHaveBeenCalledWith({
		workflowName: 'custom',
	})
})

test('runModuleWithRegistry queues inline workflows.create calls without runAt or idempotencyKey', async () => {
	silenceIncidentalRuntimeWarnings()
	const { workflowEnv, created } = createWorkflowEnv(null)
	const inlineCode =
		'export default async function main() { return { ok: true } }'
	const executor = mockExecutor(async (providers) => ({
		result: await requireFn(
			providers[0]!.fns,
			'packageWorkflowCreate',
		)({ code: inlineCode }),
		logs: [],
	}))

	vi.useFakeTimers()
	try {
		vi.setSystemTime(new Date('2026-05-03T12:34:56.000Z'))
		const result = await runModuleWithRegistry(
			workflowEnv,
			meCaller(),
			`import { workflows } from 'kody:runtime'
export default async function main() {
  return await workflows.create({ code: \`${inlineCode}\` })
}`,
		)

		expect(result.result).toMatchObject({
			ok: true,
			source_type: 'inline',
			workflow_name: 'inline-code',
			export_name: null,
			run_at: '2026-05-03T12:34:56.000Z',
			plan_date: '2026-05-03',
			status: 'queued',
		})
		const wrappedSource = executor.calls[0]!.source
		expect(wrappedSource).toContain('const workflows = {')
		expect(wrappedSource).toContain(
			"__kodyCallDispatcher('packageWorkflowCreate'",
		)
		expect(wrappedSource).toContain('kody: __kodyProvider')
		expect(wrappedSource).not.toMatch(/\b(?:const|let|var) kody\b/)
		expect(created).toHaveLength(1)
		expect(created[0]?.params).toEqual(
			expect.objectContaining({
				sourceType: 'inline',
				userId: ownerIdFromStored('user-1'),
				workflowName: 'inline-code',
				code: inlineCode,
				idempotencyKey: expect.stringMatching(/^generated:/),
				runAt: '2026-05-03T12:34:56.000Z',
				planDate: '2026-05-03',
			}),
		)
	} finally {
		vi.useRealTimers()
	}
})

test('runModuleWithRegistry returns the host error behind a failure a capability threw unchanged', async () => {
	silenceIncidentalRuntimeWarnings()
	const { workflowEnv } = createWorkflowEnv(null)
	const runFailingCapability = (rethrow: (error: Error) => string) =>
		mockExecutor(async (providers) => {
			try {
				await requireFn(providers[0]!.fns, 'packageWorkflowCreate')({})
			} catch (error) {
				thrown = error as Error
			}
			return { result: undefined, error: rethrow(thrown!), logs: [] }
		})
	let thrown: Error | undefined
	const code = 'export default async function main() {}'

	runFailingCapability((error) => error.message)
	const unchanged = await runModuleWithRegistry(workflowEnv, meCaller(), code)
	expect(thrown).toBeInstanceOf(Error)
	expect(unchanged.error).toBe(thrown!.message)
	expect(unchanged.capabilityError).toBe(thrown)

	runFailingCapability(() => 'The module threw its own error.')
	const replaced = await runModuleWithRegistry(workflowEnv, meCaller(), code)
	expect(replaced.error).toBe('The module threw its own error.')
	expect(replaced.capabilityError).toBeUndefined()
})

test('buildKodyFns updates package jobs through production-shaped bindings', async () => {
	silenceIncidentalRuntimeWarnings()
	const user = {
		userId: personIdFromStored('user-123'),
		email: 'user@example.com',
		displayName: 'User Example',
	}
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://heykody.dev',
		user,
		storageContext: {
			sessionId: null,
			appId: 'app-123',
			packageId: null,
			storageId: null,
		},
	})
	const userId = user.userId
	const jobId = 'package-job:pkg-1:hrv-discord-reaction-poller'
	const job: JobRecord = {
		version: 1,
		id: jobId,
		userId: brandPersonKeyedOwner(userId),
		name: 'hrv-discord-reaction-poller',
		sourceId: 'job-source-1',
		publishedCommit: 'published-commit-1',
		storageId: `job:${jobId}`,
		params: { channelId: 'discord-channel-1' },
		schedule: { type: 'interval', every: '5m' },
		timezone: 'UTC',
		enabled: true,
		killSwitchEnabled: false,
		expiresAt: null,
		createdAt: '2026-04-16T00:00:00.000Z',
		updatedAt: '2026-04-16T00:00:00.000Z',
		nextRunAt: '2026-04-16T00:05:00.000Z',
		runCount: 0,
		successCount: 0,
		errorCount: 0,
	}
	const db = createJobMutationDatabase({
		jobs: [createJobRow(job, { ...callerContext, user })],
		entitySources: [],
	})
	const repoSessionAccesses: Array<string> = []
	const jobManagerSyncPayloads: Array<{ userId: string; source?: string }> = []
	const env = createRunKodyRegistryTestEnv({
		APP_DB: db,
		SENTRY_ENVIRONMENT: 'production',
		CLOUDFLARE_ACCOUNT_ID: 'acct-test',
		CLOUDFLARE_API_TOKEN: 'token-test',
		CLOUDFLARE_API_BASE_URL: 'https://api.cloudflare.test',
		BUNDLE_ARTIFACTS_KV: createJobMutationKv(),
		REPO_SESSION: {
			idFromName(name: string) {
				repoSessionAccesses.push(name)
				throw new Error('metadata-only job updates must not publish source')
			},
			get() {
				throw new Error('metadata-only job updates must not open repo sessions')
			},
		},
		JOBS: {
			...createD1JobsStore(db),
			async syncAlarm(input: { userId: string }) {
				if (input.userId !== userId) {
					throw new Error(`Expected JOBS.syncAlarm to be scoped to ${userId}`)
				}
				jobManagerSyncPayloads.push(input)
				return { ok: true as const, userId: input.userId, nextRunAt: null }
			},
		},
	})
	const readJobRow = () =>
		db
			.prepare('SELECT * FROM jobs WHERE id = ? AND user_id = ?')
			.bind(jobId, userId)
			.first<Record<string, unknown>>()

	const kody = await buildKodyFns(env, callerContext)
	await expect(
		requireFn(kody, 'jobUpdate')({ id: jobId, enabled: false }),
	).resolves.toMatchObject({
		job_id: jobId,
		name: 'hrv-discord-reaction-poller',
		enabled: false,
		params: { channelId: 'discord-channel-1' },
	})
	expect(repoSessionAccesses).toEqual([])
	expect(jobManagerSyncPayloads).toMatchObject([{ userId }])
	await expect(readJobRow()).resolves.toMatchObject({ enabled: 0 })
})

test('buildKodyFns tracks secretSet values and runModuleWithRegistry redacts them from cyclic results and logs', async () => {
	silenceIncidentalRuntimeWarnings()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		secretSetRegistry(),
	)
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://heykody.dev',
		user: {
			userId: personIdFromStored('user-123'),
			email: 'user@example.com',
			displayName: 'User Example',
		},
	})
	const trackedSecretValues: Array<string> = []
	const trackedKody = await buildKodyFns({} as Env, callerContext, {
		trackSecretInputValue(value) {
			trackedSecretValues.push(value)
		},
	})
	await expect(
		requireFn(
			trackedKody,
			'secretSet',
		)({
			name: 'spotifyAccessToken',
			value: 'fresh-access-token',
		}),
	).resolves.toEqual({ name: 'spotifyAccessToken' })
	expect(trackedSecretValues).toEqual(['fresh-access-token'])

	mockExecutor(async (providers) => {
		await requireFn(
			providers[0]!.fns,
			'secretSet',
		)({
			name: 'spotifyAccessToken',
			value: 'fresh-access-token',
		})
		const objectResult: Record<string, unknown> = {
			'fresh-access-token key': 'fresh-access-token value',
		}
		objectResult.self = objectResult
		const arrayResult: Array<unknown> = ['fresh-access-token array']
		arrayResult.push(arrayResult)
		const errorResult = new Error('fresh-access-token error') as Error & {
			cause?: unknown
		}
		errorResult.cause = errorResult
		return {
			result: { objectResult, arrayResult, errorResult },
			logs: ['fresh-access-token log'],
		}
	})
	const result = await runModuleWithRegistry(
		{} as Env,
		callerContext,
		`import { kody } from 'kody:runtime'

export default async function run() {
	await kody.secretSet({
		name: 'spotifyAccessToken',
		value: 'fresh-access-token',
	})
	return null
}`,
	)
	const sanitized = result.result as {
		objectResult: Record<string, unknown>
		arrayResult: Array<unknown>
		errorResult: Error & { cause?: unknown }
	}
	expect(sanitized.objectResult['[REDACTED SECRET] key']).toBe(
		'[REDACTED SECRET] value',
	)
	expect(sanitized.objectResult.self).toBe(sanitized.objectResult)
	expect(sanitized.arrayResult[0]).toBe('[REDACTED SECRET] array')
	expect(sanitized.arrayResult[1]).toBe(sanitized.arrayResult)
	expect(sanitized.errorResult.message).toBe('[REDACTED SECRET] error')
	expect(sanitized.errorResult.cause).toBe(sanitized.errorResult)
	expect(result.logs).toEqual(['[REDACTED SECRET] log'])
})

test.each(['secretSet', 'secretSetMany'])(
	'%s accepts a lone surrogate without a console observer',
	async (name) => {
		silenceIncidentalRuntimeWarnings()
		const entry = { name: 'example', value: '\uD800' }
		const args = name === 'secretSet' ? entry : { secrets: [entry] }
		const handler = vi.fn(async () => ({}))
		const capabilityRegistry = secretSetRegistry(name, handler)
		mockExecutor(async (providers) => {
			await requireFn(providers[0]!.fns, name)(args)
			return { result: null, logs: [entry.value] }
		})
		const result = await runModuleWithRegistry(
			{} as Env,
			meCaller(),
			'export default () => null',
			undefined,
			{ capabilityRegistry },
		)
		expect(handler).toHaveBeenCalledWith(args, expect.anything())
		expect(result.logs).toEqual(['[REDACTED SECRET]'])
	},
)

test.each(['secretSet', 'secretSetMany'])(
	'%s retracts the original and encoded forms from earlier console output before storing a secret',
	async (name) => {
		silenceIncidentalRuntimeWarnings()
		const secret = 'value to keep private:/=123'
		const forms = [secret, encodeURIComponent(secret), btoa(secret)]
		const seen: Array<string> = []
		const redacted = forms.map(() => '[REDACTED SECRET]')
		const onConsole = Object.assign(
			async (lines: Array<string>) => {
				seen.push(...lines)
			},
			{
				redact: async (sanitize: (value: string) => string) => {
					seen.splice(0, seen.length, ...seen.map(sanitize))
				},
			},
		)
		const handler = vi.fn(async () => {
			expect(seen).toEqual(redacted)
			return {}
		})
		const registry = secretSetRegistry(name, handler)
		const executor = mockExecutor(async (providers) => {
			const print = executor.calls[0]!.input.onConsole!
			await print(forms)
			expect(seen).toEqual(forms)
			const entry = { name: 'example', value: secret }
			await requireFn(
				providers[0]!.fns,
				name,
			)(name === 'secretSet' ? entry : { secrets: [entry] })
			await print(forms)
			return { result: null, logs: forms }
		})
		const result = await runModuleWithRegistry(
			{} as Env,
			meCaller(),
			'export default () => null',
			undefined,
			{
				onConsole,
				capabilityRegistry: registry,
			},
		)
		expect(handler).toHaveBeenCalledOnce()
		expect(seen).toEqual([...redacted, ...redacted])
		expect(result.logs).toEqual(redacted)
	},
)

test('buildKodyFns rejects package storage kody tools that collide with capabilities', async () => {
	silenceIncidentalRuntimeWarnings()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		registryWith({
			name: 'packageStorageGet',
			domain: 'storage',
			description: 'Capability that collides with a package storage helper.',
			readOnly: true,
			idempotent: true,
			inputSchema: { type: 'object', properties: {} },
			outputSchema: { type: 'object', properties: {} },
			handler: async () => ({ ok: true }),
		}),
	)
	const env = {
		STORAGE_RUNNER: {
			idFromName: (name: string) => name,
			get: () => ({}),
		},
	} as unknown as Env

	await expect(
		buildKodyFns(
			env,
			createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://heykody.dev',
				user: {
					userId: personIdFromStored('user-123'),
					email: 'user@example.com',
					displayName: 'User Example',
				},
			}),
			{
				packageStorageTools: {
					grantedPackageIds: new Set(['pkg-1']),
					runPackageId: 'pkg-1',
				},
			},
		),
	).rejects.toThrow(
		'Kody helper "packageStorageGet" collides with a capability.',
	)
})

test('packageStorage keys StorageRunner by the bound org, not the caller person', async () => {
	silenceIncidentalRuntimeWarnings()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	const names: Array<string> = []
	const env = {
		STORAGE_RUNNER: {
			idFromName: (name: string) => {
				names.push(name)
				return name
			},
			get: () => ({
				getValue: async ({ key }: { key: string }) => ({ key, value: 'v' }),
			}),
		},
	} as unknown as Env
	const user = {
		userId: personIdFromStored('person-1'),
		email: 'member@example.com',
		displayName: 'Member',
	}
	const storageNameFor = async (orgId: string | null) => {
		names.length = 0
		const fns = await buildKodyFns(
			env,
			createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://kody.codes',
				user,
				orgBinding: orgId
					? { org: { id: orgId, slug: 'team' }, role: 'member' }
					: null,
			}),
			{
				packageStorageTools: {
					grantedPackageIds: new Set(['pkg-1']),
					runPackageId: 'pkg-1',
				},
			},
		)
		await (fns as Record<string, (args: unknown) => Promise<unknown>>)
			.packageStorageGet!({ packageId: 'pkg-1', key: 'k' })
		return names.at(-1)
	}

	expect(await storageNameFor('team-org-1')).toBe(
		JSON.stringify(['team-org-1', 'package:pkg-1']),
	)
	expect(await storageNameFor(null)).toBe(
		JSON.stringify([brandPersonKeyedOwner(user.userId), 'package:pkg-1']),
	)
})

test('runModuleWithRegistry forwards package context and resolves package secrets as the trusted package', async () => {
	silenceIncidentalRuntimeWarnings()
	const env = {} as Env
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://heykody.dev',
		user: {
			userId: personIdFromStored('user-123'),
			email: 'user@example.com',
			displayName: 'User Example',
		},
		storageContext: {
			sessionId: null,
			appId: 'package-123',
			packageId: null,
			storageId: 'package-123',
		},
	})
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	const mountedRef =
		'{{secret:discordBotTokenKentPersonalAutomation|scope=user}}'
	const resolveMountedSpy = vi
		.spyOn(credentialDoor, 'resolveCredential')
		.mockImplementation(async ({ credential }) => {
			if (credential.use !== 'package-secret-mount') {
				throw new Error(`Unexpected credential use: ${credential.use}`)
			}
			const { alias } = credential
			if (alias === 'missing-token') {
				throw new PackageSecretMountError(
					'Secret "missing-token" was not found.',
				)
			}
			return {
				alias,
				name: 'discordBotTokenKentPersonalAutomation',
				ref: mountedRef,
				scope: 'user',
				packageId: 'package-123',
				kodyId: 'discord-gateway',
			}
		})
	const executor = mockExecutor()

	const result = await runModuleWithRegistry(
		env,
		callerContext,
		`import { packageContext } from 'kody:runtime'

export default async function run() {
	return packageContext?.packageId ?? null
}`,
		undefined,
		{ packageContext: { packageId: 'package-123', kodyId: 'discord-gateway' } },
	)
	expect(result.result).toBe('ok')
	const fns = executor.fns()
	const packageSecretHas = requireFn(fns, 'packageSecretHas')
	const packageSecretGet = requireFn(fns, 'packageSecretGet')
	await expect(packageSecretHas({ alias: 'token' })).resolves.toEqual({
		has: true,
	})
	await expect(packageSecretHas({ alias: 'missing-token' })).resolves.toEqual({
		has: false,
	})

	// Forged packageId args (with or without a secret-authority arg) still
	// resolve as the run's trusted package.
	for (const args of [
		{ alias: 'token' },
		{ alias: 'token', packageId: 'pkg-a-forged' },
		{
			alias: 'token',
			packageId: 'pkg-a-forged',
			[secretAuthorityArgName]: 'package-123',
		},
	]) {
		resolveMountedSpy.mockClear()
		await expect(packageSecretGet(args)).resolves.toEqual({
			value: mountedRef,
		})
		expect(resolveMountedSpy).toHaveBeenCalledExactlyOnceWith({
			env,
			orgId: callerContext.request?.org.id,
			actor: callerContext.request,
			packageStamp: { kind: 'attested', packageId: 'package-123' },
			runContextPackageId: 'package-123',
			baseUrl: callerContext.baseUrl,
			credential: {
				use: 'package-secret-mount',
				alias: 'token',
				callerContext,
			},
		})
	}
})

test('runModuleWithRegistry records execute interpretable class only on execute-surface runs and resolves run surfaces', async () => {
	silenceIncidentalRuntimeWarnings()
	const recordSpy = vi
		.spyOn(executeInterpretable, 'recordExecuteInterpretableEvent')
		.mockImplementation(async () => {})
	const { env } = envWithBundleIsolate()
	const callerContext = meCaller()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	const executor = mockExecutor()
	const packageContext = { packageId: 'pkg-1', kodyId: 'bot' }
	const glueCode = `import { kody } from 'kody:runtime'
export default async function main() { return await kody.capability_id({}) }`
	const packageCode = `import whatShipped from 'kody:@you/bot/whatShipped'
export default async function main() { return await whatShipped({}) }`

	await runModuleWithRegistry(env, callerContext, glueCode)
	expect(recordSpy).toHaveBeenCalledExactlyOnceWith(env, { source: glueCode })
	expect(executor.spy).toHaveBeenCalledWith(
		expect.objectContaining({ surface: 'execute', executeShape: 'glue' }),
	)

	recordSpy.mockClear()
	await runModuleWithRegistry(env, callerContext, packageCode, undefined, {
		packageContext,
	})
	await runModuleWithRegistry(env, callerContext, glueCode, undefined, {
		packageContext,
		runRecord: { surface: 'execute' },
	})
	expect(recordSpy).not.toHaveBeenCalled()

	executor.spy.mockClear()
	await runModuleWithRegistry(env, callerContext, packageCode, undefined, {
		packageContext,
		runRecord: null,
		runSurface: 'subscription',
	})
	await runModuleWithRegistry(env, callerContext, packageCode, undefined, {
		packageContext,
		runRecord: null,
		runRecordHandle: {
			id: 'run-keyed',
			userId: ownerIdFromStored('user-1'),
			startedAt: '2026-09-07T00:00:00.000Z',
			persistence: 'eager',
			context: { surface: 'webhook' },
		},
	})
	expect(executor.spy.mock.calls.map(([input]) => input.surface)).toEqual([
		'subscription',
		'webhook',
	])
})

test('runModuleWithRegistry passes each run package its hosted app URL', async () => {
	silenceIncidentalRuntimeWarnings()
	const env = { PACKAGE_APP_BASE_URL: 'https://kody.run' } as unknown as Env
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	vi.spyOn(hostnameLookup, 'listPackageAppLocationRows').mockImplementation(
		async ({ packageIds }) =>
			packageIds.map((packageId) => ({
				id: packageId,
				name: packageId === 'pkg-rooms' ? '@kody/rooms' : '@kody/lib',
				has_app: packageId === 'pkg-rooms' ? 1 : 0,
				hostname: null,
			})),
	)
	vi.spyOn(packageAppProfileHost, 'hasProfilePackageApp').mockResolvedValue(
		false,
	)
	const executor = mockExecutor()
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(async () => ({
		mainModule: 'entry.js',
		modules: { 'entry.js': 'export default async function main() {}' },
		dependencies: [
			{
				sourceId: 'source-lib',
				publishedCommit: 'c1',
				kodyId: 'lib',
				packageId: 'pkg-lib',
			},
		],
	}))
	await runModuleWithRegistry(
		env,
		meCaller(),
		`import { kody } from 'kody:runtime'
export default async function main() { return null }`,
		undefined,
		{ packageContext: { packageId: 'pkg-rooms', kodyId: 'rooms' } },
	)
	const call = executor.calls.at(-1)!
	expect(call.invocation).toMatchObject({
		packageContext: { packageId: 'pkg-rooms', kodyId: 'rooms' },
		packageApps: {
			'pkg-rooms': {
				hostedUrl: 'https://rooms--kody.kody.run/',
				appBasePath: '',
			},
			'pkg-lib': { hostedUrl: null, appBasePath: null },
		},
	})
	expect(call.source).toContain('snapshot.hostedUrl = app.hostedUrl')
})

test('runModuleWithRegistry keeps WorkerCode stable across params and packageContext', async () => {
	silenceIncidentalRuntimeWarnings()
	const env = {} as Env
	const callerContext = meCaller()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	const executor = mockExecutor()
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(
		async (input) => ({
			mainModule: 'entry.js',
			modules: {
				'entry.js':
					input.sourceFiles['entry.ts'] ??
					'export default async function main() { return null }',
			},
			dependencies: [],
		}),
	)

	const code = `import { kody } from 'kody:runtime'
export default async function main(params) { return params }`
	const firstParams = { sentinel: 'param-sentinel-9f3-office' }
	const secondParams = { sentinel: 'param-sentinel-9f3-kitchen' }
	const packageContext = { packageId: 'pkg-9f3', kodyId: 'bot-9f3' }
	await runModuleWithRegistry(env, callerContext, code, firstParams)
	await runModuleWithRegistry(env, callerContext, code, secondParams)
	await runModuleWithRegistry(env, callerContext, code, firstParams, {
		packageContext,
	})
	await runModuleWithRegistry(
		env,
		callerContext,
		`import { kody } from 'kody:runtime'
export default async function main(params) { return { other: true, ...params } }`,
		firstParams,
	)

	const [first, ...rest] = executor.calls
	const sameCode = rest.slice(0, 2)
	const otherCode = rest[2]!
	expect(sameCode.map((call) => call.source)).toEqual([
		first!.source,
		first!.source,
	])
	expect(sameCode.map((call) => call.input.modules)).toEqual([
		first!.input.modules,
		first!.input.modules,
	])
	expect(otherCode.input.modules).not.toEqual(first!.input.modules)
	const wrapped = first!.source
	expect(
		['__invocation.params', '__kodyTrustedPackageId', 'Object.freeze'].filter(
			(snippet) => !wrapped.includes(snippet),
		),
	).toEqual([])
	for (const leaked of [
		firstParams.sentinel,
		secondParams.sentinel,
		packageContext.packageId,
	]) {
		expect(JSON.stringify(wrapped)).not.toContain(leaked)
	}
	expect(executor.calls.slice(0, 3).map((call) => call.invocation)).toEqual([
		{ params: firstParams, packageContext: null, packageApps: {} },
		{ params: secondParams, packageContext: null, packageApps: {} },
		{
			params: firstParams,
			packageContext,
			packageApps: {
				[packageContext.packageId]: { hostedUrl: null, appBasePath: null },
			},
		},
	])

	const mintFromRun = async (call: (typeof executor.calls)[number]) =>
		await createStableDynamicWorkerId({
			userId: ownerIdFromStored('user-1'),
			storageContext: null,
			workerOptions: {
				...createDynamicWorkerCompatibilityOptions(),
				mainModule: 'executor.js',
				modules: {
					...(call.input.modules as Record<string, string>),
					'executor.js': await mcpExecutor.createExecutorModuleSource({
						code: call.source,
						providers: [{ name: 'kody', fns: {} }],
						shadowGlobalThis: false,
						timeoutMs: 1_000,
					}),
				},
			},
		})
	const ids = await Promise.all(executor.calls.map(mintFromRun))
	expect(ids.slice(1, 3)).toEqual([ids[0], ids[0]])
	expect(ids[3]).not.toBe(ids[0])
})

test('runModuleWithRegistry gives each run its own gateway executionId', async () => {
	silenceIncidentalRuntimeWarnings()
	const env = {} as Env
	const callerContext = meCaller()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	const executor = mockExecutor()
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockResolvedValue({
		mainModule: 'entry.js',
		modules: { 'entry.js': 'export default async function main() {}' },
		dependencies: [],
	})
	const code = 'export default async function main() { return null }'
	await runModuleWithRegistry(env, callerContext, code)
	await runModuleWithRegistry(env, callerContext, code)

	const [first, second] = executor.calls.map(
		(call) => call.input.gatewayProps.executionId,
	)
	expect(first).toEqual(expect.any(String))
	expect(second).toEqual(expect.any(String))
	expect(second).not.toBe(first)
})

test('runModuleWithRegistry begins a run before bundling and records a clear timeout when bundling hangs', async () => {
	silenceIncidentalRuntimeWarnings()
	vi.useFakeTimers()
	const handle = {
		id: 'run-bundle-timeout',
		userId: ownerIdFromStored('user-1'),
		startedAt: '2026-10-01T00:00:00.000Z',
		persistence: 'eager' as const,
		context: { surface: 'execute' as const, name: null },
	}
	const beginSpy = vi
		.spyOn(runRecords, 'beginRunRecord')
		.mockReturnValue(handle)
	const finishSpy = vi
		.spyOn(runRecords, 'finishRunRecord')
		.mockResolvedValue(undefined as never)
	try {
		vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(
			() => new Promise(() => {}),
		)
		vi.spyOn(
			registryModule,
			'getCapabilityRegistryForContext',
		).mockResolvedValue(emptyRegistry)

		const pending = runModuleWithRegistry(
			{} as Env,
			meCaller(),
			'export default async function main() { return 1 }',
			undefined,
			{
				runRecord: { surface: 'execute', name: null },
			},
		)
		expect(beginSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				context: expect.objectContaining({ surface: 'execute' }),
			}),
		)
		await vi.advanceTimersByTimeAsync(executeBundleTimeoutMs)
		const result = await pending
		expect(result.error).toMatch(/Execute module bundling exceeded/)
		expect(
			mcpExecutor.getExecutionErrorDetails(result.error)?.suggestedAction,
		).toEqual({
			type: 'run_locally',
			command: executeLocallyCommand,
			requires: ['node>=22.19', 'kody_cli_signed_in'],
		})
		expect(result.runId).toBe('run-bundle-timeout')
		expect(finishSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				handle,
				status: 'error',
				error: expect.objectContaining({
					name: 'ExecuteBundleTimeoutError',
				}),
			}),
		)
	} finally {
		vi.useRealTimers()
		beginSpy.mockRestore()
		finishSpy.mockRestore()
		vi.mocked(moduleGraph.buildKodyModuleBundle).mockReset()
		vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(
			async () => ({
				mainModule: 'entry.js',
				modules: {
					'entry.js':
						'export default async function main(input = {}) { return input }',
				},
				dependencies: [],
			}),
		)
	}
})

test('credential needs come from entry closures, never a pinned dependency', () => {
	const dependencies = [
		{ sourceId: 's1', publishedCommit: 'c1', kodyId: 'dep', packageId: 'dep' },
		{
			sourceId: 's2',
			publishedCommit: 'c2',
			kodyId: 'nested',
			packageId: 'nested',
			transitive: true as const,
		},
	]
	const entries = (
		packageId: string | null,
		computedImportCalleePackageId: string | null = null,
	) =>
		credentialNeedsEntryPackageIds({
			packageContext: packageId
				? ({ packageId, kodyId: packageId } as never)
				: null,
			computedImportCalleePackageId,
			dependencies,
			dynamicDependencyPackageIds: ['dynamic'],
		})
	expect(entries(null)).toEqual(['dep', 'dynamic'])
	expect(entries('own')).toEqual(['own', 'dynamic'])
	expect(entries('own', 'callee')).toEqual(['own', 'callee', 'dynamic'])
	expect(entries(null, 'callee')).toEqual(['callee', 'dynamic'])
})

test('runModuleWithRegistry bundles saved package and npm imports in a throwaway isolate', async () => {
	silenceIncidentalRuntimeWarnings()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	mockExecutor()
	const { env, isolateNames } = envWithBundleIsolate()

	await runModuleWithRegistry(
		env,
		meCaller(),
		`import { kody } from 'kody:runtime'
export default async function main() { return await kody.capability_id({}) }`,
	)
	expect(isolateNames).toEqual([])

	const saved = await runModuleWithRegistry(
		env,
		meCaller(),
		`import run from 'kody:@you/big/run'
export default async function main() { return await run({}) }`,
	)
	const npm = await runModuleWithRegistry(
		env,
		meCaller(),
		`import { z } from 'zod'
export default async function main() { return z.string().parse('ok') }`,
	)
	const reExport = await runModuleWithRegistry(
		env,
		meCaller(),
		`export { default } from
'kody:@you/big/run'`,
	)
	expect(saved.error).toBeUndefined()
	expect(npm.error).toBeUndefined()
	expect(reExport.error).toBeUndefined()
	// Three builds, one after the other, on the org's first pool instance.
	expect(isolateNames).toHaveLength(3)
	expect(new Set(isolateNames).size).toBe(1)
	expect(vi.mocked(moduleGraph.buildKodyModuleBundle)).toHaveBeenCalledWith(
		expect.objectContaining({ attachPublishedArtifacts: true }),
	)
	for (const name of isolateNames) {
		expect(name).toMatch(/^isolated-execute-bundle-pool-/)
	}
})

test('runModuleWithRegistry refuses a bundle that exceeds the build isolate limits and points at execute --local', async () => {
	silenceIncidentalRuntimeWarnings()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	const executor = mockExecutor()
	const handle = {
		id: 'run-bundle-limit',
		userId: ownerIdFromStored('user-1'),
		startedAt: '2026-11-13T00:00:00.000Z',
		persistence: 'eager' as const,
		context: { surface: 'execute' as const },
	}
	const finishSpy = vi
		.spyOn(runRecords, 'finishRunRecord')
		.mockResolvedValue(true)
	const { env } = envWithBundleIsolate(async () => {
		throw new Error(durableObjectIsolateMemoryResetMessage)
	})

	const result = await runModuleWithRegistry(
		env,
		meCaller(),
		`import { z } from 'zod'
export default async function main() { return z.string().parse('ok') }`,
		undefined,
		{ runRecordHandle: handle },
	)

	expect(result.error).toBe(executeBundleResourceLimitMessage)
	expect(result.error).toContain('https://kody.codes/docs/local-execute')
	expect(result.runId).toBe('run-bundle-limit')
	expect(executor.spy).not.toHaveBeenCalled()
	const recorded = finishSpy.mock.calls[0]?.[0].error
	expect(isMcpCallerError(recorded)).toBe(true)
	expect(mcpExecutor.getExecutionErrorDetails(result.error)).toEqual({
		kind: 'execute_bundle_too_large',
		message: executeBundleResourceLimitMessage,
		nextStep: expect.stringContaining(executeLocallyCommand),
		suggestedAction: {
			type: 'run_locally',
			command: executeLocallyCommand,
			requires: ['node>=22.19', 'kody_cli_signed_in'],
		},
	})
	finishSpy.mockRestore()
})

test('runModuleWithRegistry keeps a build failure from the isolate a caller error with its message', async () => {
	silenceIncidentalRuntimeWarnings()
	vi.spyOn(registryModule, 'getCapabilityRegistryForContext').mockResolvedValue(
		emptyRegistry,
	)
	mockExecutor()
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockRejectedValueOnce(
		new McpCallerError('Saved package "@you/missing" was not found.'),
	)
	const finishSpy = vi
		.spyOn(runRecords, 'finishRunRecord')
		.mockResolvedValue(true)
	const { env } = envWithBundleIsolate()

	const result = await runModuleWithRegistry(
		env,
		meCaller(),
		`import run from 'kody:@you/missing/run'
export default async function main() { return await run({}) }`,
		undefined,
		{
			runRecordHandle: {
				id: 'run-missing',
				userId: ownerIdFromStored('user-1'),
				startedAt: '2026-11-13T00:00:00.000Z',
				persistence: 'eager',
				context: { surface: 'execute' },
			},
		},
	)

	expect(result.error).toBe('Saved package "@you/missing" was not found.')
	expect(isMcpCallerError(finishSpy.mock.calls[0]?.[0].error)).toBe(true)
	expect(mcpExecutor.getExecutionErrorDetails(result.error)).toBeNull()
	finishSpy.mockRestore()
})
