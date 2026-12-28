import { findOrgHostError } from '../org-host/error.ts'
import { proxyOrgHost } from '../org-host/loader.ts'
import { createMcpClientHubClient } from '#worker/mcp-client/hub-client.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { z } from 'zod'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { packageRunRealtimeToolName } from '@kody-internal/shared/package-realtime-runtime-source.ts'
import {
	buildKodyToolContext,
	createWorkflowTools,
	type PackageContextOptions,
} from '#mcp/run-kody-registry.ts'
import type { CredentialClientToolOptions } from '#mcp/runtime-helper-manifest.ts'
import {
	createExecutionSecretRedactor,
	type ExecutionSecretRedactor,
} from '#worker/secrets/execution-secret-redactor.ts'
import {
	credentialCallMapSchema,
	type CredentialCallMap,
} from '#worker/credentials/credential-call-map.ts'
import {
	CredentialClientError,
	loadRunCredentialNeedEntries,
	toCredentialClientError,
	type RunCredentialEntries,
} from '#worker/credentials/credential-client.ts'
import { capabilityProxyCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import {
	isLocalExecutePackageBindingToken,
	verifyLocalExecutePackageBindingClaims,
} from '#worker/package-runtime/local-execute-package-binding.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { isMcpResumeOptions } from '#mcp/kody-mcp-server-namespaces.ts'
import { kodyMcpServerOperationDispatchName } from '#mcp/kody-mcp-unlisted-tool.ts'
import { getSavedPackageByName } from '#worker/package-registry/repo.ts'
import {
	toCapabilityOpenApiPrincipal,
	type ApiInvocationContext,
} from './context.ts'
import { ApiError, invalidRequest, notFound, toApiError } from './errors.ts'
import { serializeMcpCallerError } from '#worker/errors/caller-error.ts'
import { maxApiRequestBodyBytes } from './request-params.ts'
import {
	runCapabilityProxyAuthenticatedFetch,
	serializeAuthenticatedFetchResponse,
} from './capability-proxy-authenticated-fetch.ts'
import {
	authorizeContextCommand,
	authorizeContextFolder,
	authorizeContextLan,
	commandRequiresContextError,
	commandRuntimeName,
} from '#worker/execution-contexts/commands.ts'
import { runCapabilityProxyGatewayFetch } from './capability-proxy-gateway-fetch.ts'
import { capabilityProxyCallMap } from './native-operation-helpers.ts'
import { runCapabilityProxyOauthClientCredentials } from './capability-proxy-oauth-client-credentials.ts'
import {
	authorizeLocalExecutePackageBinding,
	createCapabilityProxyPackageHostTools,
} from './capability-proxy-package-grants.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { pushServerTiming } from '#worker/server-timing.ts'

/**
 * CapabilityProxy: the cloud half of local execute (`kody execute --local`,
 * `@kodycodes/cli`). The CLI runs modules in a local workerd and forwards every
 * `kody:runtime` call here as `{ path, args }`; this dispatches it through the
 * same `kody.*` tool map ad hoc cloud execute builds, so capabilities,
 * `kody.mcp`, and `workflows.create` behave as they do in the cloud. Static
 * `kody:@…` imports are downloaded via `POST /v1/local-execute/package-graph`
 * and embedded in that workerd — never a silent whole-module hop to
 * `kody.execute`. Local CPU is never metered; each hop is one `api_call`, and
 * the capability behind it meters itself as usual.
 *
 * Authenticated outbound fetch uses `kody.authenticatedFetch` (placeholder +
 * fetch-gateway on origin). Secret-bearing ambient `fetch` uses
 * `kody.gatewayFetch` the same way. OAuth client-credentials grants use
 * `kody.oauthClientCredentials`. Stamped `packageStorage` / `packageSecrets`
 * hop as `kody.packageStorage*` / `kody.packageSecret*` with per-call
 * ownership checks — long-lived OAuth tokens and secret
 * plaintext never enter local workerd.
 */

export const capabilityProxyLimits = {
	maxPathSegments: 8,
	maxPathSegmentLength: 200,
	maxArgs: 8,
	maxRequestBytes: maxApiRequestBodyBytes,
} as const

/** Feature flags in the session response, for clients to detect host support. */
export const capabilityProxyFeatures = ['credential-call-map'] as const

const pathSegmentSchema = z
	.string()
	.min(1)
	.max(capabilityProxyLimits.maxPathSegmentLength)

export const capabilityProxyCallInputSchema = z
	.object({
		path: z
			.array(pathSegmentSchema)
			.min(2)
			.max(capabilityProxyLimits.maxPathSegments)
			.describe(
				"`kody:runtime` property path, e.g. `['kody','emailSend']`, `['kody','mcp','home','lights_on']`, or `['workflows','create']`.",
			),
		args: z
			.array(z.unknown())
			.max(capabilityProxyLimits.maxArgs)
			.describe('Positional arguments passed to the runtime function.'),
		conversationId: z
			.string()
			.min(1)
			.max(64)
			.optional()
			.describe('Optional MCP conversation id to attribute the call to.'),
		credentials: credentialCallMapSchema
			.optional()
			.describe(
				'Credential picks for this local run, by need key (CLI `--credential key=name`), read by `kody.credentialClient*` calls. Same shape as `execute` `credentials`. Picks choose only among credentials you can Use.',
			),
	})
	.strict()

export type CapabilityProxyCallInput = z.infer<
	typeof capabilityProxyCallInputSchema
>

export const capabilityProxyCallOutputSchema = z.object({
	result: z.unknown().describe('Return value of the runtime call (JSON).'),
})

export const capabilityProxySessionOutputSchema = z.object({
	scopes: z.array(z.string()),
	expiresAt: z
		.string()
		.describe('Sliding expiry; every proxied call pushes it forward.'),
	maxExpiresAt: z.string().describe('Absolute expiry of the token.'),
	idleTtlSeconds: z.number().int(),
	user: z.object({ userId: z.string(), email: z.string() }),
	features: z
		.array(z.string())
		.describe(
			'Optional host features this proxy serves, e.g. `credential-call-map` (the `credentials` call field and `kody.credentialClientCheck`).',
		),
	limits: z.object({
		maxPathSegments: z.number().int(),
		maxArgs: z.number().int(),
		maxRequestBytes: z.number().int(),
	}),
})

export function capabilityProxyUsageEntityId(params: unknown) {
	const parsed = capabilityProxyCallInputSchema.safeParse(params)
	return parsed.success
		? `capability-proxy:${parsed.data.path.join('.')}`.slice(0, 200)
		: 'capability-proxy:invalid'
}

function describePath(path: ReadonlyArray<string>) {
	return path.join('.')
}

class CapabilityInvocationError extends Error {
	constructor(cause: unknown) {
		super('Capability invocation failed.', { cause })
		this.name = 'CapabilityInvocationError'
	}
}

async function invokeCapability<T>(invoke: () => Promise<T> | T) {
	try {
		return await invoke()
	} catch (error) {
		throw new CapabilityInvocationError(error)
	}
}

/**
 * Local execute has no host run, so handles bind to the CapabilityProxy
 * credential instead. A package stamp from local workerd is the package
 * graph's signed binding, and stays a claim until `package:execute` on it
 * holds. A bare package id is refused.
 */
export function createCapabilityProxyCredentialClientTools(
	ctx: ApiInvocationContext,
	callMap: CredentialCallMap | null,
): CredentialClientToolOptions | undefined {
	const request = ctx.callerContext.request
	if (!request) return undefined
	const runEntriesByKey = new Map<string, Promise<RunCredentialEntries>>()
	return {
		binding: capabilityProxyCredentialClientBinding(request),
		callMap,
		resolvePackageId: async (requested) => {
			const packageId = typeof requested === 'string' ? requested.trim() : ''
			if (!packageId) return null
			try {
				return await authorizeLocalExecutePackageBinding({
					db: ctx.env.APP_DB,
					env: ctx.env,
					request,
					orgUserId: request.org.id,
					packageBinding: packageId,
				})
			} catch (error) {
				throw (
					toCredentialClientError(error) ??
					new CredentialClientError({
						code: 'credential_denied',
						message: 'This package is not one you can execute here.',
						retryWith: [],
					})
				)
			}
		},
		// Entries come only from the verified binding the call claims;
		// `resolvePackageId` has already checked `package:execute` on it.
		runEntries: async (requested) => {
			if (!isLocalExecutePackageBindingToken(requested)) return null
			const { entryPackageIds } = await verifyLocalExecutePackageBindingClaims({
				env: ctx.env,
				token: requested,
				subject: {
					org: request.org.id,
					actor: request.actor?.userId ?? null,
				},
			}).catch((error: unknown) => {
				reportHandledError('capability_proxy.binding_claims', error)
				return { entryPackageIds: [] as Array<string> }
			})
			if (entryPackageIds.length === 0) return null
			const cacheKey = entryPackageIds.join('\n')
			let entries = runEntriesByKey.get(cacheKey)
			if (!entries) {
				entries = loadRunCredentialNeedEntries({
					env: ctx.env,
					orgId: request.org.id,
					packageIds: entryPackageIds,
					request,
				}).then((loaded) => loaded.entries)
				runEntriesByKey.set(cacheKey, entries)
			}
			return await entries
		},
		...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
	}
}

/**
 * Package-local workerd sends its signed package binding as the second
 * argument of `kody.mcp.<server>.$tools.<tool>(args, { packageBinding })`. Verify it
 * (and `package:execute` on the package it names) and act as that package,
 * claimed. No binding means no package, as before.
 */
async function authorizeLocalMcpPackageBinding(
	ctx: ApiInvocationContext,
	options: unknown,
): Promise<{ kind: 'claimed'; packageId: string } | null> {
	if (options === undefined || options === null) return null
	if (typeof options !== 'object' || Array.isArray(options)) {
		throw invalidRequest(
			'kody.mcp calls take (args, { packageBinding }) at most; the second argument must be an object.',
		)
	}
	const { packageBinding } = options as { packageBinding?: unknown }
	if (packageBinding === undefined) return null
	const request = requireMcpRequest(ctx.callerContext)
	const packageId = await authorizeLocalExecutePackageBinding({
		db: ctx.env.APP_DB,
		env: ctx.env,
		request,
		orgUserId: request.org.id,
		packageBinding,
	})
	return { kind: 'claimed', packageId }
}

/**
 * Re-reads one MCP server's tool list from the server. False when the server
 * could not be asked, so the caller keeps the list it had.
 */
async function refreshMcpServerTools(
	ctx: ApiInvocationContext,
	serverId: string,
) {
	const userId = ctx.callerContext.request?.org.id ?? null
	if (!userId) return false
	try {
		const result = await createMcpClientHubClient({
			env: ctx.env,
			userId,
			...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
		}).refreshServer({ serverId })
		return result.state === 'ready'
	} catch (error) {
		reportHandledError('mcp.unknown_tool_refresh', error)
		return false
	}
}

const packageHostToolNames = new Set([
	'packageStorageGet',
	'packageStorageList',
	'packageStorageSql',
	'packageStorageSqlBatch',
	'packageStorageSet',
	'packageStorageDelete',
	'packageStorageClear',
	'packageSecretGet',
	'packageSecretHas',
	'packageEventDispatch',
])

const workflowPackageContextCache = new PromiseLruCache<PackageContextOptions>({
	ttlMs: 60_000,
	limit: 256,
})

async function resolveContextRunWorkflowPackageContext(
	ctx: ApiInvocationContext,
): Promise<PackageContextOptions> {
	if (ctx.principal.kind !== 'execution-context-run') return null
	// Only operator-owned package automation runs inherit their owning package's
	// workflow context. Shared runs and ad hoc execute must never inherit it.
	if (!ctx.principal.byOperator) return null
	const packageName = ctx.principal.automationPackageName
	if (!packageName) return null
	const ownerId = ctx.callerContext.request?.org.id ?? null
	if (!ownerId) return null
	const cacheKey = JSON.stringify([
		ctx.principal.ecid,
		ctx.principal.runId,
		ctx.principal.deadline,
		ownerId,
		packageName,
	])
	return await workflowPackageContextCache.getOrCreate({
		cacheKey,
		create: async () => {
			const saved = await getSavedPackageByName(ctx.env.APP_DB, {
				userId: ownerId,
				name: packageName,
			})
			if (!saved) return null
			return {
				packageId: saved.id,
				kodyId: saved.kodyId,
				sourceId: saved.sourceId,
			}
		},
	})
}

async function callKodyPath(input: {
	ctx: ApiInvocationContext
	path: ReadonlyArray<string>
	args: ReadonlyArray<unknown>
	redactor: ExecutionSecretRedactor
	callMap: CredentialCallMap | null
}) {
	const { ctx, path, args, redactor, callMap } = input
	const [, name] = path
	if (path.length === 2 && name === packageRunRealtimeToolName) {
		return pushServerTiming(ctx.serverTiming, 'dispatch', () =>
			invokeCapability(async () => {
				const { runCapabilityProxyPackageRealtime } =
					await import('./capability-proxy-package-realtime.ts')
				return await runCapabilityProxyPackageRealtime(ctx, args)
			}),
		)
	}
	if (
		path.length === 2 &&
		(name === 'authenticatedFetch' || name === 'gatewayFetch')
	) {
		return pushServerTiming(ctx.serverTiming, 'dispatch', () =>
			invokeCapability(async () => {
				const orgHost = await proxyOrgHost(
					ctx.env.LOADER,
					requireMcpRequest(ctx.callerContext).org.id,
					ctx.env.PLATFORM_HOST_EVENTS,
					ctx.loopbackExports,
				)
				const response =
					name === 'authenticatedFetch'
						? await runCapabilityProxyAuthenticatedFetch({ ctx, args, orgHost })
						: await runCapabilityProxyGatewayFetch({
								ctx,
								args,
								callMap,
								orgHost,
							})
				return serializeAuthenticatedFetchResponse(response, orgHost)
			}),
		)
	}
	if (path.length === 2 && name === 'oauthClientCredentials') {
		return pushServerTiming(ctx.serverTiming, 'dispatch', () =>
			invokeCapability(() =>
				runCapabilityProxyOauthClientCredentials({ ctx, args }),
			),
		)
	}
	if (
		path.length === 2 &&
		typeof name === 'string' &&
		packageHostToolNames.has(name)
	) {
		const packageHostTools = await pushServerTiming(
			ctx.serverTiming,
			'pkg_host_tools',
			() =>
				createCapabilityProxyPackageHostTools({
					loopbackExports: ctx.loopbackExports,
					env: ctx.env,
					callerContext: ctx.callerContext,
					waitUntil: ctx.waitUntil,
					serverTiming:
						name === 'packageStorageSet' &&
						ctx.principal.kind === 'execution-context-run'
							? ctx.serverTiming
							: undefined,
				}),
		)
		const tool = Object.hasOwn(packageHostTools, name)
			? packageHostTools[name]
			: undefined
		if (!tool) {
			throw notFound(
				`Unknown runtime function kody.${path.slice(1).join('.')}.`,
			)
		}
		return pushServerTiming(ctx.serverTiming, 'dispatch', () =>
			invokeCapability(() => tool(args[0])),
		)
	}
	const credentialClientTools =
		typeof name === 'string' && name.startsWith('credentialClient')
			? createCapabilityProxyCredentialClientTools(ctx, callMap)
			: undefined
	const localPackageStamp =
		path[1] === 'mcp'
			? await invokeCapability(() =>
					authorizeLocalMcpPackageBinding(ctx, args[1]),
				)
			: null
	const needsWorkflowPackageContext =
		typeof name === 'string' &&
		(name === 'workflows' || name.startsWith('packageWorkflow'))
	const workflowPackageContext = needsWorkflowPackageContext
		? await resolveContextRunWorkflowPackageContext(ctx)
		: null
	const singleCapabilityName =
		path.length === 2 && typeof name === 'string' && name !== 'mcp'
			? name
			: undefined
	const mcpHost =
		path.length === 4 && name === 'mcp' && ctx.callerContext.request
			? await proxyOrgHost(
					ctx.env.LOADER,
					ctx.callerContext.request.org.id,
					ctx.env.PLATFORM_HOST_EVENTS,
					ctx.loopbackExports,
				)
			: undefined
	const loadToolContext = () =>
		pushServerTiming(ctx.serverTiming, 'tool_ctx', () =>
			buildKodyToolContext(ctx.env, ctx.callerContext, {
				...(localPackageStamp ? { localPackageStamp } : {}),
				trackSecretInputValue: (value) => redactor.track(value),
				...(singleCapabilityName ? { singleCapabilityName } : {}),
				...(mcpHost
					? {
							proxyMcpTool: {
								host: mcpHost,
								serverName: path[2]!,
								toolName: path[3]!,
							},
						}
					: {}),
				...(needsWorkflowPackageContext
					? {
							workflowTools: createWorkflowTools({
								loopbackExports: ctx.loopbackExports,
								localExecuteHop: true,
								env: ctx.env,
								callerContext: ctx.callerContext,
								packageContext: workflowPackageContext,
							}),
						}
					: {}),
				openApiPrincipal: toCapabilityOpenApiPrincipal(ctx.principal),
				localExecuteHop: true,
				...(ctx.callerContext.request
					? {
							credentialClientBinding: capabilityProxyCredentialClientBinding(
								ctx.callerContext.request,
							),
						}
					: {}),
				...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
				...(credentialClientTools ? { credentialClientTools } : {}),
			}),
		)
	const { tools, mcpServers } = await loadToolContext()
	if (path[1] === 'mcp') {
		// path[3] is the tool for the direct call from before $tools.
		// Remove when: package codemod 0023-mcp-tools-namespace scans show no
		// saved package calls a tool directly.
		const serverName = path[2]
		const toolName =
			path.length === 5 && path[3] === '$tools'
				? path[4]
				: path.length === 4 && !path[3]?.startsWith('$')
					? path[3]
					: undefined
		if (!serverName || !toolName) {
			throw notFound(
				`kody.mcp calls must look like kody.mcp.<server>.$tools.<tool>(args); got ${describePath(path)}.`,
			)
		}
		const server = mcpServers.find((entry) => entry.name === serverName)
		if (!server) {
			throw notFound(
				`Unknown MCP server "${serverName}". Available MCP servers: ${
					mcpServers.map((entry) => entry.name).join(', ') || '(none)'
				}.`,
			)
		}
		if (!server.status.connected) {
			throw invalidRequest(server.status.unavailableMessage)
		}
		// Answering a request for input repeats the call with the token Kody
		// returned, as the execute sandbox does.
		const operate = Object.hasOwn(tools, kodyMcpServerOperationDispatchName)
			? tools[kodyMcpServerOperationDispatchName]
			: undefined
		const options = args[1]
		if (operate && isMcpResumeOptions(options)) {
			return pushServerTiming(ctx.serverTiming, 'dispatch', () =>
				invokeCapability(() =>
					operate({
						server: serverName,
						operation: {
							type: 'tools.call',
							tool: toolName,
							args: args[0] ?? {},
							resume: options.resume,
							responses: options.responses,
						},
					}),
				),
			)
		}
		// tools map is keyed by raw capability.name (`mcp:server:tool`). Cloud
		// ToolDispatcher indexes by sanitizeToolName (dispatchName); looking up
		// dispatchName here misses colon-bearing keys and throws Unknown tool
		// while still listing the short name as available (#2949).
		const toolKey = `mcp:${serverName}:${toolName}`
		const findTool = (context: {
			tools: typeof tools
			server: typeof server
		}) =>
			context.server.capabilities.some((entry) => entry.name === toolName)
				? context.tools[toolKey]
				: undefined
		let known = server
		let tool = findTool({ tools, server })
		if (!tool) {
			// The saved tool list can be older than the server (it restarted
			// with new tools). Ask the server once before calling it unknown.
			const refreshed = await refreshMcpServerTools(ctx, server.serverId)
			if (refreshed) {
				const fresh = await loadToolContext()
				const freshServer = fresh.mcpServers.find(
					(entry) => entry.name === serverName,
				)
				if (freshServer) {
					known = freshServer
					tool = findTool({ tools: fresh.tools, server: freshServer })
				}
			}
		}
		if (!tool) {
			throw notFound(
				`Unknown tool "${toolName}" for MCP server "${serverName}". Available tools: ${
					known.capabilities.map((entry) => entry.name).join(', ') || '(none)'
				}.`,
			)
		}
		const found = tool
		return pushServerTiming(ctx.serverTiming, 'dispatch', () =>
			invokeCapability(() => found(args[0])),
		)
	}
	const tool = name && Object.hasOwn(tools, name) ? tools[name] : undefined
	if (path.length !== 2 || !tool) {
		throw notFound(`Unknown runtime function kody.${path.slice(1).join('.')}.`)
	}
	return pushServerTiming(ctx.serverTiming, 'dispatch', () =>
		invokeCapability(() => tool(args[0])),
	)
}

async function dispatchCapabilityProxyCall(input: {
	ctx: ApiInvocationContext
	call: CapabilityProxyCallInput
	redactor: ExecutionSecretRedactor
}) {
	const { ctx, call, redactor } = input
	const [root, name] = call.path
	if (root === 'kody' && name === commandRuntimeName) {
		if (call.path.length === 3 && call.path[2] === 'authorize') {
			return await authorizeContextCommand(ctx, call.args[0])
		}
		throw commandRequiresContextError()
	}
	if (
		root === 'kody' &&
		name === 'lan' &&
		call.path.length === 3 &&
		call.path[2] === 'authorize'
	) {
		return await authorizeContextLan(ctx, call.args[0])
	}
	if (
		root === 'kody' &&
		name === 'fs' &&
		call.path.length === 3 &&
		call.path[2] === 'authorize'
	) {
		return await authorizeContextFolder(ctx, call.args[0])
	}
	if (root === 'kody') {
		return callKodyPath({
			ctx,
			path: call.path,
			args: call.args,
			redactor,
			callMap: capabilityProxyCallMap(ctx, call.credentials),
		})
	}
	if (root === 'workflows' && name === 'create' && call.path.length === 2) {
		const workflowTools = createWorkflowTools({
			loopbackExports: ctx.loopbackExports,
			localExecuteHop: true,
			env: ctx.env,
			callerContext: ctx.callerContext,
			packageContext: await resolveContextRunWorkflowPackageContext(ctx),
		})
		return invokeCapability(() => workflowTools.create(call.args[0] as never))
	}
	throw notFound(
		`Unknown runtime path ${describePath(call.path)}. CapabilityProxy serves kody.*, kody.authenticatedFetch, kody.gatewayFetch, kody.oauthClientCredentials, kody.mcp.<server>.$tools.<tool>, kody.packageStorage* / kody.packageSecret* / kody.packageEventDispatch, and workflows.create.`,
	)
}

/**
 * Run one proxied `kody:runtime` call. Errors the capability throws reach
 * local user code with the message cloud execute would show, minus secret
 * values the call wrote and API tokens. Platform failures outside the
 * capability return the generic internal error and are logged here.
 */
const capabilityPathSegmentPattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

/** First two static runtime segments only (never connector/package names). */
function capabilityProxyOperationName(path: ReadonlyArray<string>) {
	const [root, name] = path
	if (
		(root === 'kody' || root === 'workflows') &&
		name !== undefined &&
		capabilityPathSegmentPattern.test(name)
	) {
		return `capability:${root}.${name}`
	}
	return 'capability_proxy'
}

export async function runCapabilityProxyCall(input: {
	ctx: ApiInvocationContext
	call: CapabilityProxyCallInput
}) {
	const redactor = createExecutionSecretRedactor()
	try {
		return {
			result:
				(await dispatchCapabilityProxyCall({ ...input, redactor })) ?? null,
		}
	} catch (error) {
		const fromCapability = error instanceof CapabilityInvocationError
		const cause = fromCapability ? error.cause : error
		const orgHostError = findOrgHostError(cause)
		if (orgHostError) {
			throw orgHostError
		}
		const apiError = toApiError(cause, {
			operation: capabilityProxyOperationName(input.call.path),
		})
		if (
			cause instanceof ApiError ||
			apiError.status < 500 ||
			// Transient Artifacts git (and similar) already mapped to sanitized
			// 503 internal_error — keep that envelope instead of capability_error.
			(apiError.status === 503 && apiError.code === 'internal_error') ||
			apiError.code === 'authorization_unavailable'
		) {
			const caller =
				apiError.status < 500 ? serializeMcpCallerError(cause) : undefined
			throwRedacted(
				apiError,
				redactor,
				caller && { name: caller.name, code: caller.code },
			)
		}
		if (fromCapability) {
			throw new ApiError({
				status: 500,
				code: 'capability_error',
				message: redactor.redactErrorMessage(getErrorMessage(cause)),
			})
		}
		console.error('capability-proxy platform failure', {
			path: describePath(input.call.path),
			userId: input.ctx.callerContext.user?.userId ?? null,
			error: redactor.redactErrorMessage(getErrorMessage(cause)),
		})
		throw apiError
	}
}

function throwRedacted(
	apiError: ApiError,
	redactor: ExecutionSecretRedactor,
	caller = apiError.caller,
): never {
	const message = redactor.redactErrorMessage(apiError.message)
	if (message === apiError.message && caller === apiError.caller) throw apiError
	throw new ApiError({
		status: apiError.status,
		code: apiError.code,
		message,
		details: redactor.redactUnknown(apiError.details),
		caller,
		headers: apiError.headers,
		meteringUserId: apiError.meteringUserId,
		cause: apiError,
	})
}
