import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import { OutboundCallError } from '@kody-internal/shared/effect/outbound.ts'
import { filesDomain } from './files/domain.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	featureFlagKeys,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'
import type * as FeatureFlagExposure from '#worker/feature-flags/exposure.ts'
import type * as FeatureFlagService from '#worker/feature-flags/service.ts'
import type { FeatureFlagEvaluation } from '#worker/feature-flags/service.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	isRetryableD1LockRemapError,
	transientDatabaseUnavailableMessage,
} from '#worker/d1-retry.ts'
import {
	assertCallerCanAccessCapability,
	callerFeatureFlagEvaluationError,
	callerCanAccessCapability,
	filterCapabilityRegistryForCaller,
	filterCapabilityRegistryMcpServersForCaller,
	callerFeatureFlagEvaluationFailure,
	callerFeatureFlagEvaluationTtlMs,
	resolveCallerFeatureFlags,
	type CallerFeatureFlags,
} from './access-control.ts'
import type { BuiltCapabilityRegistry } from './build-capability-registry.ts'
import type { Capability } from './types.ts'
import { everyFeatureFlag } from '#worker/test-support/feature-flag-map.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'

beforeEach(() => {
	logAuditEventSpy.mockReturnValue(
		Effect.succeed({ persisted: false, failedSinks: [] }),
	)
})

const flagMocks = vi.hoisted(() => ({
	getFeatureFlagEvaluationsForUser:
		vi.fn<typeof FeatureFlagService.getFeatureFlagEvaluationsForUser>(),
	recordFeatureFlagExposures: vi.fn<
		typeof FeatureFlagExposure.recordFeatureFlagExposures
	>(() => Effect.void),
	reportInfraHiccup: vi.fn((_report: unknown) => undefined),
}))

vi.mock('#worker/infra-hiccup-sentry.ts', () => ({
	captureInfraHiccup: flagMocks.reportInfraHiccup,
}))

vi.mock('#worker/feature-flags/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof FeatureFlagService>()
	return {
		...actual,
		getFeatureFlagEvaluationsForUser: (
			...args: Parameters<typeof actual.getFeatureFlagEvaluationsForUser>
		) =>
			Effect.suspend(() => flagMocks.getFeatureFlagEvaluationsForUser(...args)),
	}
})

vi.mock('#worker/feature-flags/exposure.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof FeatureFlagExposure>()
	return {
		...actual,
		recordFeatureFlagExposures: (
			...args: Parameters<typeof actual.recordFeatureFlagExposures>
		) => flagMocks.recordFeatureFlagExposures(...args),
	}
})

function createFlagMap(enabled: boolean): CallerFeatureFlags {
	return everyFeatureFlag(false, { 'demo-indicator': enabled })
}

function createCapability(
	name: string,
	featureFlag?: Capability['featureFlag'],
): Capability {
	return {
		name,
		domain: 'meta',
		description: 'Capability for access-control tests.',
		keywords: [],
		readOnly: true,
		idempotent: true,
		destructive: false,
		orgPermission: 'none',
		contextRuns: 'deny',
		requiresLivePerson: 'never',
		...(featureFlag ? { featureFlag } : {}),
		source: 'builtin',
		inputSchema: { type: 'object', properties: {} },
		inputTypeDefinition: 'type ExampleInput = Record<string, never>',
		handler() {
			return Effect.succeed({ ok: true })
		},
	}
}

const flagged = createCapability('example_flagged', 'demo-indicator')
const open = createCapability('example_open')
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

function createRegistry(
	capabilities: Array<Capability>,
): BuiltCapabilityRegistry {
	const capabilityMap = Object.fromEntries(
		capabilities.map((capability) => [capability.name, capability]),
	)
	return {
		capabilityList: capabilities,
		capabilityDomains: [
			{
				name: 'meta',
				description: 'Meta domain for access-control tests.',
			},
		],
		capabilityDomainDescriptionsByName: {
			meta: 'Meta domain for access-control tests.',
		},
		capabilityMap: capabilityMap as BuiltCapabilityRegistry['capabilityMap'],
		capabilitySpecs: Object.fromEntries(
			capabilities.map((capability) => [
				capability.name,
				{
					name: capability.name,
					domain: capability.domain,
					description: capability.description,
					keywords: capability.keywords,
					readOnly: capability.readOnly,
					idempotent: capability.idempotent,
					destructive: capability.destructive,
					orgPermission: capability.orgPermission,
					...(capability.featureFlag
						? { featureFlag: capability.featureFlag }
						: {}),
					source: capability.source,
					inputFields: [],
					requiredInputFields: [],
					outputFields: [],
					inputSchema: capability.inputSchema,
					inputTypeDefinition: capability.inputTypeDefinition,
				},
			]),
		) as BuiltCapabilityRegistry['capabilitySpecs'],
		capabilityToolDescriptors: {},
		capabilityHandlers: Object.fromEntries(
			capabilities.map((capability) => [capability.name, capability.handler]),
		) as BuiltCapabilityRegistry['capabilityHandlers'],
	}
}

test('featureFlag-gated capabilities are denied and hidden when the flag is off', async () => {
	const disabledFlags = createFlagMap(false)

	expect(callerCanAccessCapability(callerContext, flagged, disabledFlags)).toBe(
		false,
	)
	expect(callerCanAccessCapability(callerContext, open, disabledFlags)).toBe(
		true,
	)

	await expect(
		runCapabilityEffect(
			assertCallerCanAccessCapability(callerContext, flagged, {
				featureFlags: disabledFlags,
			}),
		),
	).rejects.toThrow(/lacks required feature flag "demo-indicator"/)

	const filtered = filterCapabilityRegistryForCaller(
		createRegistry([flagged, open]),
		callerContext,
		disabledFlags,
	)
	expect(filtered.capabilityMap.example_flagged).toBeUndefined()
	expect(filtered.capabilityMap.example_open).toBeTruthy()
})

test('featureFlag-gated capabilities are allowed when the flag is on', async () => {
	const enabledFlags = createFlagMap(true)

	expect(callerCanAccessCapability(callerContext, flagged, enabledFlags)).toBe(
		true,
	)
	await expect(
		runCapabilityEffect(
			assertCallerCanAccessCapability(callerContext, flagged, {
				featureFlags: enabledFlags,
			}),
		),
	).resolves.toBeUndefined()

	const filtered = filterCapabilityRegistryForCaller(
		createRegistry([flagged]),
		callerContext,
		enabledFlags,
	)
	expect(filtered.capabilityMap.example_flagged).toBeTruthy()
})

test('featureFlag-gated capabilities fail closed when the flag map is missing', () => {
	expect(callerCanAccessCapability(callerContext, flagged)).toBe(false)
	expect(callerCanAccessCapability(callerContext, flagged, null)).toBe(false)
})

test('featureFlag-gated capabilities require an authenticated caller', async () => {
	const anonymousContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
	})
	const enabledFlags = createFlagMap(true)

	expect(
		callerCanAccessCapability(anonymousContext, flagged, enabledFlags),
	).toBe(false)
	await expect(
		runCapabilityEffect(
			assertCallerCanAccessCapability(anonymousContext, flagged, {
				featureFlags: enabledFlags,
			}),
		),
	).rejects.toThrow(/Authenticated MCP user is required/)

	const filtered = filterCapabilityRegistryForCaller(
		createRegistry([flagged, open]),
		anonymousContext,
		enabledFlags,
	)
	expect(filtered.capabilityMap.example_flagged).toBeUndefined()
	expect(filtered.capabilityMap.example_open).toBeTruthy()
})

test('team-org schedule, webhook, and jobRunNow keep admin tools; interactive member cannot (#3541)', () => {
	const adminCapability: Capability = {
		...createCapability('adminExample'),
		requiredRole: 'admin',
	}
	const teamOrgId = testStableUserIdFromEmail('team-org@example.com')
	const adminPersonId = personIdFromStored(
		testStableUserIdFromEmail('admin@example.com'),
	)
	const teamOrgUser = {
		userId: personIdFromStored(teamOrgId),
		email: '',
		username: 'team-org',
		displayName: 'Team Org',
		roles: ['user'] as Array<'user'>,
	}
	const enablement = {
		id: 'en-1',
		enabler: { userId: adminPersonId, username: 'admin' },
		role: 'owner' as const,
	}
	const scheduleOrgCaller = createMcpCallerContext({
		source: {
			kind: 'schedule',
			jobId: 'job-team',
			enablement,
		},
		executionOrigin: 'background',
		baseUrl: 'https://example.com',
		user: teamOrgUser,
	})
	const webhookOrgCaller = createMcpCallerContext({
		source: {
			kind: 'webhook',
			sourceId: 'ep-1',
			enablement,
		},
		executionOrigin: 'background',
		baseUrl: 'https://example.com',
		user: teamOrgUser,
	})
	const clickerLineage = createMcpCallerContext({
		source: { kind: 'session' },
		baseUrl: 'https://example.com',
		user: {
			userId: adminPersonId,
			email: 'admin@example.com',
			username: 'admin',
			displayName: 'admin',
			roles: ['admin'],
		},
	}).request!
	const jobRunNowOrgCaller = createMcpCallerContext({
		source: { kind: 'inherited', lineage: clickerLineage },
		executionOrigin: 'background',
		baseUrl: 'https://example.com',
		user: teamOrgUser,
	})
	const interactiveMember = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored(
				testStableUserIdFromEmail('member@example.com'),
			),
			email: 'member@example.com',
			displayName: 'member',
			roles: ['user'],
		},
	})

	expect(callerCanAccessCapability(scheduleOrgCaller, adminCapability)).toBe(
		true,
	)
	expect(callerCanAccessCapability(webhookOrgCaller, adminCapability)).toBe(
		true,
	)
	expect(callerCanAccessCapability(jobRunNowOrgCaller, adminCapability)).toBe(
		true,
	)
	expect(callerCanAccessCapability(interactiveMember, adminCapability)).toBe(
		false,
	)

	const registry = createRegistry([adminCapability, open])
	expect(
		filterCapabilityRegistryForCaller(registry, scheduleOrgCaller).capabilityMap
			.adminExample,
	).toBeTruthy()
	expect(
		filterCapabilityRegistryForCaller(registry, webhookOrgCaller).capabilityMap
			.adminExample,
	).toBeTruthy()
	expect(
		filterCapabilityRegistryForCaller(registry, jobRunNowOrgCaller)
			.capabilityMap.adminExample,
	).toBeTruthy()
	expect(
		filterCapabilityRegistryForCaller(registry, interactiveMember).capabilityMap
			.adminExample,
	).toBeUndefined()
})

test('discovery filter hides package-locked MCP server capabilities by server id', () => {
	const locked: Capability = {
		...createCapability('mcp:notion:search'),
		domain: 'mcp:notion',
		source: 'mcp-server',
		mcpServer: {
			serverId: 'server-notion',
			serverName: 'notion',
			kodyName: 'notion',
			mcpToolName: 'search',
			toolName: 'search',
		},
	}
	const anyContext: Capability = {
		...createCapability('mcp:linear:list'),
		domain: 'mcp:linear',
		source: 'mcp-server',
		mcpServer: {
			serverId: 'server-linear',
			serverName: 'linear',
			kodyName: 'linear',
			mcpToolName: 'list',
			toolName: 'list',
		},
	}
	const registry = createRegistry([locked, anyContext, open])
	const filtered = filterCapabilityRegistryMcpServersForCaller(
		registry,
		new Set(['server-linear']),
	)
	expect(filtered.capabilityMap['mcp:notion:search']).toBeUndefined()
	expect(filtered.capabilityMap['mcp:linear:list']).toBeTruthy()
	expect(filtered.capabilityMap.example_open).toBeTruthy()
})

function createEvaluations(
	enabledByKey: Partial<Record<FeatureFlagKey, boolean>> = {},
): Record<FeatureFlagKey, FeatureFlagEvaluation> {
	return Object.fromEntries(
		featureFlagKeys.map((key) => [
			key,
			{
				enabled: enabledByKey[key] === true,
				source: 'default' as const,
			},
		]),
	) as Record<FeatureFlagKey, FeatureFlagEvaluation>
}

function createFlagResolveEnv(numericUserId: number) {
	return {
		APP_DB: {
			prepare() {
				return {
					bind() {
						return {
							async first() {
								return { id: numericUserId }
							},
						}
					},
				}
			},
		},
	} as unknown as Env
}

test('one MCP request records flag exposures once and reuses the request evaluation', async () => {
	const stableUserId = testStableUserIdFromEmail('flags@example.com')
	const requestContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored(stableUserId),
			email: 'flags@example.com',
			displayName: 'flags',
			roles: ['user'],
		},
	})
	const evaluations = createEvaluations({ profiles: true })
	flagMocks.getFeatureFlagEvaluationsForUser.mockReset()
	flagMocks.recordFeatureFlagExposures.mockClear()
	flagMocks.getFeatureFlagEvaluationsForUser.mockReturnValue(
		Effect.succeed(evaluations),
	)

	const env = createFlagResolveEnv(42)

	// Same request call sites as a tools/call: registerExecuteTool, live
	// kill-switch re-read, and registry filtering (serial + overlapping).
	const [registered, live, filtered] = await Promise.all([
		runCapabilityEffect(resolveCallerFeatureFlags(env, requestContext)),
		runCapabilityEffect(resolveCallerFeatureFlags(env, requestContext)),
		runCapabilityEffect(resolveCallerFeatureFlags(env, requestContext)),
	])
	const fourth = await runCapabilityEffect(
		resolveCallerFeatureFlags(env, requestContext),
	)

	expect(registered.profiles).toBe(true)
	expect(live).toBe(registered)
	expect(filtered).toBe(registered)
	expect(fourth).toBe(registered)
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(1)
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledWith(
		expect.anything(),
		42,
		{ orgId: requestContext.request?.org.id },
	)
	expect(flagMocks.recordFeatureFlagExposures).toHaveBeenCalledTimes(1)

	// A new caller context inside the TTL reuses the evaluation and does not
	// write another exposure. Counts drop versus one write per request.
	const nextRequestContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored(stableUserId),
			email: 'flags@example.com',
			displayName: 'flags',
			roles: ['user'],
		},
	})
	await runCapabilityEffect(resolveCallerFeatureFlags(env, nextRequestContext))
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(1)
	expect(flagMocks.recordFeatureFlagExposures).toHaveBeenCalledTimes(1)

	const afterTtlMs = Date.now() + callerFeatureFlagEvaluationTtlMs + 1
	vi.useFakeTimers()
	vi.setSystemTime(afterTtlMs)
	try {
		const afterTtl = createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored(stableUserId),
				email: 'flags@example.com',
				displayName: 'flags',
				roles: ['user'],
			},
		})
		await runCapabilityEffect(resolveCallerFeatureFlags(env, afterTtl))
		expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(2)
		expect(flagMocks.recordFeatureFlagExposures).toHaveBeenCalledTimes(2)
	} finally {
		vi.useRealTimers()
	}
})

function failFlagRead(cause: Error) {
	return Effect.fail(
		new OutboundCallError({
			operation: 'feature-flags.service.getFeatureFlagEvaluationsForUser.all',
			reason: 'failed',
			message: cause.message,
			cause,
		}),
	)
}

test('flag evaluation failure fails closed, skips exposures, and is not cached', async () => {
	const stableUserId = testStableUserIdFromEmail('flag-eval-fail@example.com')
	const env = createFlagResolveEnv(7)
	flagMocks.getFeatureFlagEvaluationsForUser.mockReset()
	flagMocks.recordFeatureFlagExposures.mockClear()
	const d1Error = new Error('d1 down')
	flagMocks.getFeatureFlagEvaluationsForUser.mockReturnValue(
		failFlagRead(d1Error),
	)
	const caller = () =>
		createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored(stableUserId),
				email: 'flag-eval-fail@example.com',
				displayName: 'flags',
				roles: ['user'],
			},
		})

	const firstContext = caller()
	const flags = await runCapabilityEffect(
		resolveCallerFeatureFlags(env, firstContext),
	)
	expect(flags.profiles).toBe(false)
	expect(
		await runCapabilityEffect(
			callerFeatureFlagEvaluationFailure(env, firstContext),
		),
	).toEqual({
		cause: d1Error,
	})
	expect(flagMocks.recordFeatureFlagExposures).not.toHaveBeenCalled()
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(1)

	const secondContext = caller()
	await runCapabilityEffect(resolveCallerFeatureFlags(env, secondContext))
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(2)
})

function d1OverloadedError() {
	return new Error(
		'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
	)
}

function flagCaller(email: string) {
	return createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored(testStableUserIdFromEmail(email)),
			email,
			displayName: 'flags',
			roles: ['user'],
		},
	})
}

test('an overloaded D1 flag read is retried and the call proceeds', async () => {
	const env = createFlagResolveEnv(8)
	flagMocks.getFeatureFlagEvaluationsForUser.mockReset()
	flagMocks.getFeatureFlagEvaluationsForUser
		.mockReturnValueOnce(failFlagRead(d1OverloadedError()))
		.mockReturnValueOnce(Effect.succeed(createEvaluations({ profiles: true })))

	const context = flagCaller('flag-overload-once@example.com')
	const flags = await runCapabilityEffect(
		resolveCallerFeatureFlags(env, context),
	)

	expect(flags.profiles).toBe(true)
	expect(
		await runCapabilityEffect(callerFeatureFlagEvaluationFailure(env, context)),
	).toBeNull()
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(2)
})

test('persistent D1 overload refuses as a transient d1 hiccup, not a generic failure', async () => {
	const env = createFlagResolveEnv(9)
	flagMocks.getFeatureFlagEvaluationsForUser.mockReset()
	flagMocks.reportInfraHiccup.mockClear()
	const overloaded = d1OverloadedError()
	flagMocks.getFeatureFlagEvaluationsForUser.mockReturnValue(
		failFlagRead(overloaded),
	)

	const context = flagCaller('flag-overload-persistent@example.com')
	const failure = await runCapabilityEffect(
		callerFeatureFlagEvaluationFailure(env, context),
	)

	expect(failure).toEqual({ cause: overloaded })
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(3)
	const error = callerFeatureFlagEvaluationError(failure?.cause)
	expect(error.message).toBe(transientDatabaseUnavailableMessage)
	expect(error.cause).toBe(overloaded)
	expect(isRetryableD1LockRemapError(error)).toBe(true)
	expect(flagMocks.reportInfraHiccup).toHaveBeenCalledExactlyOnceWith({
		kind: 'd1_transient',
		operation: 'mcp_execute_feature_flags',
		attempts: 3,
		errorClass: 'overloaded',
	})
})

test('an overloaded flag user lookup is retried too', async () => {
	let lookups = 0
	const env = {
		APP_DB: {
			prepare: () => ({
				bind: () => ({
					async first() {
						lookups += 1
						if (lookups === 1) throw d1OverloadedError()
						return { id: 10 }
					},
				}),
			}),
		},
	} as unknown as Env
	flagMocks.getFeatureFlagEvaluationsForUser.mockReset()
	flagMocks.getFeatureFlagEvaluationsForUser.mockReturnValue(
		Effect.succeed(createEvaluations({ profiles: true })),
	)

	const context = flagCaller('flag-user-overload@example.com')
	expect(
		(await runCapabilityEffect(resolveCallerFeatureFlags(env, context)))
			.profiles,
	).toBe(true)
	expect(lookups).toBe(2)
})

test('non-transient flag failures are not retried and stay a generic error', async () => {
	const env = createFlagResolveEnv(11)
	flagMocks.getFeatureFlagEvaluationsForUser.mockReset()
	flagMocks.reportInfraHiccup.mockClear()
	const badSql = new Error(
		'D1_ERROR: no such table: feature_flags: SQLITE_ERROR',
	)
	flagMocks.getFeatureFlagEvaluationsForUser.mockReturnValue(
		failFlagRead(badSql),
	)

	const context = flagCaller('flag-bad-sql@example.com')
	const failure = await runCapabilityEffect(
		callerFeatureFlagEvaluationFailure(env, context),
	)

	expect(failure).toEqual({ cause: badSql })
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(1)
	const error = callerFeatureFlagEvaluationError(failure?.cause)
	expect(error.message).toBe('Feature flag evaluation failed')
	expect(isRetryableD1LockRemapError(error)).toBe(false)
	expect(flagMocks.reportInfraHiccup).not.toHaveBeenCalled()
})

test('an exhausted Durable Object reset stays a generic, Sentry-visible error', () => {
	flagMocks.reportInfraHiccup.mockClear()
	const reset = new Error(
		'D1_ERROR: Durable Object reset because its code was updated.',
	)

	const error = callerFeatureFlagEvaluationError(reset)

	expect(error.message).toBe('Feature flag evaluation failed')
	expect(error.cause).toBe(reset)
	expect(flagMocks.reportInfraHiccup).not.toHaveBeenCalled()
})

test('an unresolved flag user is not cached across requests', async () => {
	const stableUserId = testStableUserIdFromEmail('flag-unresolved@example.com')
	let numericUserId: number | null = null
	const env = {
		APP_DB: {
			prepare() {
				return {
					bind() {
						return {
							async first() {
								return numericUserId === null ? null : { id: numericUserId }
							},
						}
					},
				}
			},
		},
	} as unknown as Env
	flagMocks.getFeatureFlagEvaluationsForUser.mockReset()
	flagMocks.recordFeatureFlagExposures.mockClear()
	flagMocks.getFeatureFlagEvaluationsForUser.mockReturnValue(
		Effect.succeed(createEvaluations({ profiles: true })),
	)
	const caller = () =>
		createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored(stableUserId),
				email: 'flag-unresolved@example.com',
				displayName: 'flags',
				roles: ['user'],
			},
		})

	const missing = await runCapabilityEffect(
		resolveCallerFeatureFlags(env, caller()),
	)
	expect(missing.profiles).toBe(false)
	expect(
		await runCapabilityEffect(
			callerFeatureFlagEvaluationFailure(env, caller()),
		),
	).toBeNull()
	expect(flagMocks.getFeatureFlagEvaluationsForUser).not.toHaveBeenCalled()

	numericUserId = 11
	const present = await runCapabilityEffect(
		resolveCallerFeatureFlags(env, caller()),
	)
	expect(present.profiles).toBe(true)
	expect(flagMocks.getFeatureFlagEvaluationsForUser).toHaveBeenCalledTimes(1)
})

test('workspace file capabilities are hidden and denied when Files is off', async () => {
	const disabledFlags = createFlagMap(false)
	const registry = createRegistry([...filesDomain.capabilities, open])
	const filtered = filterCapabilityRegistryForCaller(
		registry,
		callerContext,
		disabledFlags,
	)
	for (const capability of filesDomain.capabilities) {
		expect(filtered.capabilityMap[capability.name]).toBeUndefined()
		await expect(
			runCapabilityEffect(
				assertCallerCanAccessCapability(callerContext, capability, {
					featureFlags: disabledFlags,
				}),
			),
		).rejects.toThrow(/files-workspace/)
	}
	expect(filtered.capabilityMap.example_open).toBeTruthy()
})
