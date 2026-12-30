import {
	isExecutePath,
	withIncidentNote,
} from '@kody-internal/shared/active-incidents.ts'
import {
	startExecuteRequest,
	type ExecuteRequestTrace,
} from '#worker/usage/execute-request-trace.ts'
import { EncodedProxyResult } from '../org-host/loader.ts'
import {
	gateCapabilityProxyCpuBudget,
	type CapabilityProxyCpuBudgetRoute,
} from './capability-proxy-cpu-budget.ts'
import { publishCapabilityProxyCpuMarker } from '#worker/usage/capability-proxy-cpu.ts'
import {
	handleLocalExecutePackageWasmRoute,
	isLocalExecutePackageWasmRoute,
} from './local-execute-package-wasm-route.ts'
import { readClientCapabilities } from './client-capabilities.ts'
import {
	formatServerTimingHeader,
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import {
	guestClaimCapabilityName,
	guestClaimFinishCapabilityName,
	guestPhase,
} from '#worker/guest/guest-accounts.ts'
import { guestRestrictionError } from '#worker/guest/guest-policy.ts'
import { ifNoneMatchMatches } from '@kody-internal/shared/if-none-match.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	capabilityProxyGatewayFetchPath,
	ecpGatewayHopTimingHeader,
	ecpSignatureHeader,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	assertAccountWritableDb,
	measureAccountWriteLease,
	withAccountWriteLease,
	withRunAccountWriteLease,
} from '#worker/account/deletion-state.ts'
import { findIndexedCapability } from '#mcp/capabilities/registry.ts'
import { loadBuiltinCapabilityDetail } from '#mcp/capabilities/builtin-domains.ts'
import { isReadOnlyStorageSqlQuery } from '#worker/storage-runner.ts'
import { redeemCliCredentialBootstrap } from '#worker/api-tokens/cli-credential-bootstrap.ts'
import {
	exchangeCiOidcToken,
	oidcTokenExchangeInputSchema,
} from '#worker/ci-oidc/exchange.ts'
import {
	recordUsage,
	usageAttributionFieldsFromRequest,
} from '#worker/usage/record-usage.ts'
import { authenticateApiRequest } from './authenticate.ts'
import {
	beginApiTokenPreflight,
	type ApiTokenPreflight,
} from './api-token-preflight.ts'
import {
	emitHopDiagnostic,
	hopDiagnosticHeader,
	newHopDiagnosticId,
	type HopDiagnosticBinding,
} from '#worker/execution-contexts/hop-diagnostic.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { recordClientVersion } from '#worker/usage/client-version-telemetry.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import {
	handleExecutionContextKeyRoute,
	isExecutionContextKeyRoute,
} from '#worker/execution-contexts/key-routes.ts'
import {
	createApiInvocationContext,
	type ApiInvocationContext,
} from './context.ts'
import {
	handlePublishBuildRoute,
	isPublishBuildRoute,
} from '#worker/publish-offload/http.ts'
import { servePublishBuilderArtifact } from '#worker/publish-offload/builder-artifact.ts'
import { handlePackagePreviewApi } from '#worker/package-previews/http.ts'
import {
	buildOpenApiDocument,
	kodyApiVersion,
	resolveNativeApiOperation,
} from './document.ts'
import {
	ApiError,
	apiErrorResponse,
	invalidRequest,
	notFound,
	toApiError,
} from './errors.ts'
import {
	type SurfacePermission,
	surfacePermissionList,
} from '#worker/authorization/authorize.ts'
import {
	authorizeApiRoute,
	capabilityProxyObservationEntityId,
	invokeApiOperation,
	isCapabilityProxyOperation,
	operationAllowsCliOauth,
	isCliCredentialBootstrapRedeemOperation,
	isOidcTokenExchangeOperation,
} from './invoke.ts'
import {
	capabilityProxyGatewayFetchResponse,
	gatewayFetchErrorHeaderName,
	runCapabilityProxyGatewayFetchStream,
} from './capability-proxy-gateway-fetch-stream.ts'
import { parseNativeInput } from './native-operation-helpers.ts'
import { nativeApiOperationDefinitions } from './native-operations.ts'
import {
	assertNativeOutputMatchesSchema,
	shouldCheckNativeOutput,
} from './native-output-check.ts'
import {
	apiOperationUsesQueryInputs,
	capabilityNameForOperation,
	isCapabilityProxyGatewayFetchOperation,
	matchApiRoute,
	type ApiOperation,
} from './operations.ts'
import { maxApiRequestBodyBytes } from './api-body-limits.ts'
import { reportApiServerError } from './report-server-error.ts'
import {
	mergeApiParams,
	readJsonBody,
	readQueryParams,
} from './request-params.ts'
import { bootstrapRedeemInputSchema } from './token-operations.ts'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

export const openApiDocumentPath = '/openapi.json'

const readOnlyPackageHostToolNames = new Set([
	'packageStorageGet',
	'packageStorageList',
	'packageSecretGet',
	'packageSecretHas',
])

const nonReadOnlyCapabilityProxyFastPaths = new Set([
	'packageStorageSqlBatch',
	'packageStorageSet',
	'packageStorageDelete',
	'packageStorageClear',
	'packageEventDispatch',
	'authenticatedFetch',
	'gatewayFetch',
	'oauthClientCredentials',
])

type ResolvedHttpOperation = {
	permission: SurfacePermission
	readOnly: boolean
	inputSchema: Record<string, unknown>
}

async function resolveHttpOperation(
	operation: ApiOperation,
): Promise<ResolvedHttpOperation> {
	if (operation.kind === 'native') {
		return resolveNativeApiOperation(operation)
	}
	const capabilityName = capabilityNameForOperation(operation)
	const capability = await findIndexedCapability(capabilityName)
	if (!capability) {
		throw new Error(
			`Open API operation "${operation.operationId}" has no capability "${capabilityName}".`,
		)
	}
	let inputSchema: Record<string, unknown> = {}
	if (apiOperationUsesQueryInputs(operation.method)) {
		const detail = await loadBuiltinCapabilityDetail(
			capability.domain,
			capability.name,
		)
		if (detail?.inputSchema) {
			inputSchema = detail.inputSchema as Record<string, unknown>
		}
	}
	return {
		permission:
			operation.deprecatedForward?.permission ?? capability.orgPermission,
		readOnly: capability.readOnly,
		inputSchema,
	}
}

async function isReadOnlyCapabilityProxyCall(
	operationId: string,
	params: Record<string, unknown>,
): Promise<boolean> {
	if (operationId !== 'capabilityProxyCall') return false
	const path = params.path
	if (!Array.isArray(path) || path.length !== 2 || path[0] !== 'kody') {
		return false
	}
	const name = path[1]
	if (typeof name !== 'string') return false
	if (nonReadOnlyCapabilityProxyFastPaths.has(name)) return false
	if (readOnlyPackageHostToolNames.has(name)) return true
	if (name === 'packageStorageSql') {
		const args = params.args
		const first =
			Array.isArray(args) && args[0] && typeof args[0] === 'object'
				? (args[0] as { query?: unknown })
				: null
		return (
			first !== null &&
			typeof first.query === 'string' &&
			isReadOnlyStorageSqlQuery(first.query)
		)
	}
	const capability = await findIndexedCapability(name)
	if (capability?.readOnly !== true) return false
	return !operationNeedsAccountWriteLease({
		readOnly: true,
		permission: capability.orgPermission,
	})
}

/**
 * An execution-context run checks its requester's account state with its run
 * access, alongside the session
 * check, so read calls on that run skip the separate check here.
 */
function checksAccountStateHere(ctx: ApiInvocationContext) {
	return ctx.principal.kind !== 'execution-context-run'
}

function operationNeedsAccountWriteLease(resolved: {
	readOnly: boolean
	permission: SurfacePermission
}) {
	if (!resolved.readOnly) return true
	return surfacePermissionList(resolved.permission).some(
		(permission) =>
			permission.endsWith(':write') ||
			permission.endsWith(':delete') ||
			permission.endsWith(':create') ||
			permission.endsWith(':use') ||
			permission.endsWith(':send') ||
			permission.endsWith(':publish'),
	)
}

/**
 * Serialized OpenAPI document per server origin with a strong ETag equal to
 * the SHA-256 of the body, so clients revalidate by content rather than by
 * age. Built once per isolate per origin, like the document itself.
 */
const openApiResponseBody = isolateMemoByKey((serverUrl) =>
	buildOpenApiDocument({ serverUrl }).then(async (document) => {
		const text = JSON.stringify(document)
		return { text, etag: `"${await sha256Hex(text)}"` }
	}),
)

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(text),
	)
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
}

function json(body: unknown, init: ResponseInit = {}) {
	return Response.json(body ?? null, {
		...init,
		headers: { 'Cache-Control': 'no-store', ...init.headers },
	})
}

function deprecatedForwardHeaders(
	operation: ApiOperation,
): Record<string, string> | undefined {
	if (operation.kind !== 'capability' || !operation.deprecatedForward) {
		return undefined
	}
	const { deprecatedAt, sunset } = operation.deprecatedForward
	const deprecatedUnixSeconds = Math.floor(
		new Date(`${deprecatedAt}T00:00:00.000Z`).getTime() / 1000,
	)
	return {
		Deprecation: `@${deprecatedUnixSeconds}`,
		Sunset: new Date(`${sunset}T00:00:00.000Z`).toUTCString(),
		Link: '<https://kody.codes/docs/api-versioning.md>; rel="deprecation"',
	}
}

async function readOperationParams(input: {
	request: Request
	url: URL
	match: Extract<ReturnType<typeof matchApiRoute>, { kind: 'match' }>
	inputSchema: Record<string, unknown>
	executeTrace?: ExecuteRequestTrace
}) {
	if (apiOperationUsesQueryInputs(input.match.operation.method)) {
		return mergeApiParams(
			input.match.pathParams,
			readQueryParams(input.url.searchParams, input.inputSchema),
		)
	}
	const maxBytes = maxApiRequestBodyBytes
	input.executeTrace?.phase('body')
	const body = await readJsonBody(
		input.request,
		maxBytes,
		input.executeTrace?.parse,
	)
	switch (body.kind) {
		case 'too_large':
			throw new ApiError({
				status: 413,
				code: 'payload_too_large',
				message: `Request body is ${body.byteLength} bytes; the maximum is ${maxBytes} bytes.`,
			})
		case 'unsupported_media_type':
			throw new ApiError({
				status: 415,
				code: 'unsupported_media_type',
				message: 'Request body must be application/json.',
			})
		case 'ok':
			return mergeApiParams(input.match.pathParams, body.body)
		default: {
			const exhaustive: never = body
			throw new Error(`Unexpected body result: ${String(exhaustive)}`)
		}
	}
}

type OperationInput = {
	request: Request
	url: URL
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
	loopbackExports?: Cloudflare.Exports
	serverTiming: Array<ServerTimingEntry>
	onHopDiagnostic: (binding: HopDiagnosticBinding) => void
}

/**
 * Run the matched operation. A request that ends before its operation starts
 * (a check refused it, a gate stopped it, its body could not be read) forgets
 * the statements the one-batch sign-in remembered for its token.
 */
async function handleOperation(
	input: OperationInput,
	match: ReturnType<typeof matchApiRoute>,
	executeTrace?: ExecuteRequestTrace,
) {
	const started: { preflight: ApiTokenPreflight | null } = { preflight: null }
	try {
		return await handleMatchedOperation(input, match, executeTrace, started)
	} catch (error) {
		// Does nothing once the operation has started.
		started.preflight?.refused()
		throw error
	}
}

async function handleMatchedOperation(
	input: OperationInput,
	match: ReturnType<typeof matchApiRoute>,
	executeTrace: ExecuteRequestTrace | undefined,
	started: { preflight: ApiTokenPreflight | null },
) {
	switch (match.kind) {
		case 'not_found':
			throw notFound(
				`No route for ${input.request.method} ${input.url.pathname}. See ${openApiDocumentPath}.`,
			)
		case 'method_not_allowed':
			throw new ApiError({
				status: 405,
				code: 'method_not_allowed',
				message: `Method ${input.request.method} is not allowed here.`,
				headers: { Allow: match.allow.join(', ') },
			})
		case 'match':
			break
		default: {
			const exhaustive: never = match
			throw new Error(`Unexpected route match: ${String(exhaustive)}`)
		}
	}
	const startedAt = Date.now()
	const matchedOperation = match.operation

	// CI OIDC exchange: the issuer-signed JWT is the credential (no Bearer).
	if (isOidcTokenExchangeOperation(matchedOperation)) {
		if (input.request.headers.get('Authorization')) {
			throw invalidRequest(
				'Do not send Authorization on the OIDC token exchange; the CI OIDC JWT in subject_token is the credential.',
			)
		}
		const resolved = await resolveHttpOperation(matchedOperation)
		const params = await readOperationParams({
			request: input.request,
			url: input.url,
			match,
			inputSchema: resolved.inputSchema,
		})
		const exchanged = await exchangeCiOidcToken({
			env: input.env,
			appOrigin: input.appOrigin,
			params: parseNativeInput(oidcTokenExchangeInputSchema, params),
			waitUntil: input.waitUntil,
		})
		input.waitUntil(
			recordUsage(
				input.env,
				{
					userId: exchanged.actingUserId,
					eventType: 'api_call',
					entityId: matchedOperation.operationId,
					durationMs: Date.now() - startedAt,
					outcome: 'success',
				},
				{ waitUntil: input.waitUntil },
			),
		)
		if (shouldCheckNativeOutput(input.env)) {
			assertNativeOutputMatchesSchema({
				operationId: matchedOperation.operationId,
				outputSchema:
					nativeApiOperationDefinitions.oidcTokenExchange.outputSchema,
				result: exchanged.output,
			})
		}
		return json(exchanged.output)
	}

	// ADR 0056: CLI bootstrap redeem is code-authenticated only (no Bearer).
	if (isCliCredentialBootstrapRedeemOperation(matchedOperation)) {
		if (input.request.headers.get('Authorization')) {
			throw invalidRequest(
				'Do not send Authorization on bootstrap redeem; the one-shot code is the credential.',
			)
		}
		const resolved = await resolveHttpOperation(matchedOperation)
		const params = await readOperationParams({
			request: input.request,
			url: input.url,
			match,
			inputSchema: resolved.inputSchema,
		})
		const redeemInput = parseNativeInput(bootstrapRedeemInputSchema, params)
		const redeemed = await redeemCliCredentialBootstrap({
			db: input.env.APP_DB,
			auditDb: input.env.AUDIT_DB,
			code: redeemInput.code,
			env: input.env,
			...(redeemInput.lifetime === undefined
				? {}
				: { lifetime: redeemInput.lifetime }),
			...(redeemInput.idle_ttl_seconds === undefined
				? {}
				: { idleTtlSeconds: redeemInput.idle_ttl_seconds }),
			...(redeemInput.max_lifetime_seconds === undefined
				? {}
				: { maxLifetimeSeconds: redeemInput.max_lifetime_seconds }),
		})
		input.waitUntil(
			recordUsage(
				input.env,
				{
					userId: redeemed.userId,
					eventType: 'api_call',
					entityId: matchedOperation.operationId,
					durationMs: Date.now() - startedAt,
					outcome: 'success',
				},
				{ waitUntil: input.waitUntil },
			),
		)
		const result = {
			...redeemed.token,
			login_org: redeemed.loginOrg,
			user_id: redeemed.userId,
		}
		input.waitUntil(
			recordClientVersion({
				env: input.env,
				headers: input.request.headers,
				surface: 'api',
				userId: () => redeemed.userId,
			}),
		)
		if (shouldCheckNativeOutput(input.env)) {
			assertNativeOutputMatchesSchema({
				operationId: matchedOperation.operationId,
				outputSchema:
					nativeApiOperationDefinitions.cliCredentialBootstrapRedeem
						.outputSchema,
				result,
			})
		}
		return json(result)
	}

	function recordCapabilityProxyObservation(observation: {
		userId: OwnerId
		failureCode: string
		request?: Parameters<typeof usageAttributionFieldsFromRequest>[0]
	}) {
		if (!isCapabilityProxyOperation(matchedOperation)) return
		input.waitUntil(
			recordUsage(
				input.env,
				{
					userId: observation.userId,
					eventType: 'api_call',
					entityId: capabilityProxyObservationEntityId({
						baseEntityId: matchedOperation.operationId,
						outcome: 'error',
						failureCode: observation.failureCode,
					}),
					durationMs: Date.now() - startedAt,
					outcome: 'error',
					...usageAttributionFieldsFromRequest(observation.request),
				},
				{ waitUntil: input.waitUntil },
			),
		)
	}

	// Phases on the response, so a slow call shows where its time went.
	const { serverTiming } = input
	// Null unless the request carries a Kody API token: then the checks below
	// read through `preflight.env`, and nothing else does.
	const preflight = beginApiTokenPreflight(input)
	started.preflight = preflight
	let ctx
	try {
		ctx = await pushServerTiming(serverTiming, 'auth', () =>
			authenticateApiRequest({
				...input,
				...(preflight ? { env: preflight.env, backgroundEnv: input.env } : {}),
				// CLI `kody login` OAuth is accepted on local-execute routes (older
				// CLIs) and on POST /v1/tokens/device (mint a device kody_at_).
				// Other Open API ops stay `kody_at_`-only (ADR 0053/0055).
				allowMcpOauth: operationAllowsCliOauth(matchedOperation),
				allowExecutionContextLease:
					isCapabilityProxyOperation(matchedOperation),
				serverTiming,
			}),
		)
	} catch (error) {
		const apiError = toApiError(error)
		if (apiError instanceof ApiError && apiError.meteringUserId) {
			recordCapabilityProxyObservation({
				userId: apiError.meteringUserId,
				failureCode: apiError.code,
			})
		}
		throw error
	}
	if (preflight) {
		// The operation gets a context that holds the env's own database.
		ctx = createApiInvocationContext({
			env: input.env,
			callerContext: ctx.callerContext,
			principal: ctx.principal,
			...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
		})
	}
	if (input.loopbackExports) ctx.loopbackExports = input.loopbackExports
	ctx.serverTiming = serverTiming
	if (executeTrace) ctx.executeTrace = executeTrace
	ctx.clientIp = getRequestIp(input.request)
	ctx.clientCapabilities = readClientCapabilities(input.request.headers)
	const resolved = await resolveHttpOperation(matchedOperation)
	// Authorize before param parse so under-scoped tokens get 403
	// insufficient_scope instead of 400 parse errors. CapabilityProxy
	// preflight failures meter here (one event); invoke still meters the hop
	// after params are accepted.
	try {
		await pushServerTiming(serverTiming, 'authorize', () =>
			authorizeApiRoute(
				{
					env: preflight?.env ?? ctx.env,
					request: ctx.callerContext.request,
				},
				matchedOperation,
				resolved.permission,
			),
		)
	} catch (error) {
		const apiError = toApiError(error)
		if (apiError instanceof ApiError) {
			recordCapabilityProxyObservation({
				userId: personalOrgIdForPerson(ctx.callerContext.user),
				failureCode: apiError.code,
				request: ctx.callerContext.request,
			})
		}
		throw error
	}
	if (isCapabilityProxyGatewayFetchOperation(matchedOperation)) {
		// The stream handler has its own account gate, on the env's database.
		preflight?.handOver()
		return handleCapabilityProxyGatewayFetchStream({
			request: input.request,
			ctx,
			env: input.env,
			waitUntil: input.waitUntil,
			startedAt,
			operationId: matchedOperation.operationId,
			resolved,
			...(preflight ? { operationStarts: () => preflight.finish() } : {}),
		})
	}
	const cpuBudgetRoute: CapabilityProxyCpuBudgetRoute | null =
		matchedOperation.operationId === 'capabilityProxyCall'
			? 'capability_proxy_call'
			: matchedOperation.operationId === 'appFetch'
				? 'app_fetch'
				: null
	if (cpuBudgetRoute) {
		const billingOrgId =
			ctx.callerContext.request?.org.id ??
			personalOrgIdForPerson(ctx.callerContext.user)
		await pushServerTiming(serverTiming, 'cpuBudget', () =>
			gateCapabilityProxyCpuBudget({
				env: input.env,
				orgId: billingOrgId,
				route: cpuBudgetRoute,
				waitUntil: input.waitUntil,
			}),
		)
		publishCapabilityProxyCpuMarker({
			orgId: billingOrgId,
			route: cpuBudgetRoute,
		})
	}
	const guestExpiresAt = ctx.callerContext.user?.guestExpiresAt
	if (
		guestExpiresAt &&
		guestPhase(guestExpiresAt) === 'hold' &&
		matchedOperation.operationId !== guestClaimCapabilityName &&
		matchedOperation.operationId !== guestClaimFinishCapabilityName &&
		operationNeedsAccountWriteLease(resolved)
	) {
		throw toApiError(
			await guestRestrictionError({
				env: input.env,
				baseUrl: input.appOrigin,
				personId: ctx.callerContext.user.userId,
				blocked: 'running code and saving changes',
				code: 'guest_claim_required',
			}),
		)
	}
	// How long a body takes to arrive is the client's choice. A check that
	// runs after it reads the database itself, as it does without the batch.
	if (input.request.body) preflight?.readDirectly()
	const params = await readOperationParams({
		request: input.request,
		url: input.url,
		match,
		inputSchema: resolved.inputSchema,
		executeTrace,
	})
	executeTrace?.phase('prepare')
	const userId = personalOrgIdForPerson(ctx.callerContext.user)
	const run = () => {
		// Every check and gate has passed: the statements are remembered.
		preflight?.finish()
		return pushServerTiming(serverTiming, 'operation', () =>
			invokeApiOperation({
				operationId: matchedOperation.operationId,
				params,
				ctx,
			}),
		)
	}
	const respond = (result: unknown) => {
		const headers = {
			...deprecatedForwardHeaders(matchedOperation),
			'Server-Timing': formatServerTimingHeader(serverTiming),
		}
		const serialized =
			matchedOperation.operationId === 'capabilityProxyCall' &&
			typeof result === 'object' &&
			result &&
			'result' in result &&
			result.result instanceof EncodedProxyResult
				? result.result.response
				: matchedOperation.operationId === 'localExecutePackageGraph' &&
					  result instanceof Response
					? result
					: null
		if (serialized) {
			const response = new Response(serialized.body, serialized)
			response.headers.set('Server-Timing', headers['Server-Timing'])
			response.headers.set('Cache-Control', 'no-store')
			return response
		}
		executeTrace?.serialize()
		return json(result, { headers })
	}
	const writes =
		operationNeedsAccountWriteLease(resolved) &&
		!(await isReadOnlyCapabilityProxyCall(matchedOperation.operationId, params))
	if (!writes) {
		if (checksAccountStateHere(ctx)) {
			await pushServerTiming(serverTiming, 'accountState', () =>
				assertAccountWritableDb((preflight?.env ?? input.env).APP_DB, userId),
			)
		}
		return respond(await run())
	}
	// A write keeps its own account check, inside its write lease and on the
	// env's database. The lease calls `run` once that check has passed.
	preflight?.handOver()
	return respond(
		await withOperationWriteLease({
			ctx,
			env: input.env,
			stableUserId: userId,
			operationId: matchedOperation.operationId,
			write: run,
		}),
	)
}

/** Context run hops share their run's lease; every other caller leases per call. */
async function withOperationWriteLease<T>(input: {
	ctx: ApiInvocationContext
	env: Env
	stableUserId: OwnerId
	operationId: string
	write: () => Promise<T>
}) {
	const { principal } = input.ctx
	const serverTiming = input.ctx.serverTiming
	serverTiming?.push({ name: 'write_lease_exclusive', durationMs: 0 })
	return measureAccountWriteLease(
		serverTiming,
		input.write,
		(write, timing) => {
			const lease = {
				db: input.env.APP_DB,
				ownerId: input.stableUserId,
				env: input.env,
				serverTiming: timing,
				write,
			}
			return principal.kind === 'execution-context-run'
				? withRunAccountWriteLease({
						...lease,
						runKey: `${principal.ecid}:${principal.runId}`,
					})
				: withAccountWriteLease({
						...lease,
						holder: `api:${input.operationId}`,
					})
		},
	)
}

async function handleCapabilityProxyGatewayFetchStream(input: {
	request: Request
	ctx: ApiInvocationContext
	env: Env
	waitUntil: (promise: Promise<unknown>) => void
	startedAt: number
	operationId: string
	resolved: ResolvedHttpOperation
	/** Called once the account gate has passed, as the operation starts. */
	operationStarts?: () => void
}) {
	const userId = personalOrgIdForPerson(input.ctx.callerContext.user)
	const run = () => {
		input.operationStarts?.()
		return pushServerTiming(input.ctx.serverTiming, 'operation', () =>
			runCapabilityProxyGatewayFetchStream({
				ctx: input.ctx,
				request: input.request,
			}),
		)
	}
	let outcome: 'success' | 'error' = 'error'
	let failureCode: string | null = null
	try {
		const writes = operationNeedsAccountWriteLease(input.resolved)
		let response: Response
		if (!writes) {
			if (checksAccountStateHere(input.ctx)) {
				await pushServerTiming(input.ctx.serverTiming, 'accountState', () =>
					assertAccountWritableDb(input.env.APP_DB, userId),
				)
			}
			response = await run()
		} else {
			response = await withOperationWriteLease({
				ctx: input.ctx,
				env: input.env,
				stableUserId: userId,
				operationId: input.operationId,
				write: run,
			})
		}
		outcome = 'success'
		return capabilityProxyGatewayFetchResponse(response, input.ctx)
	} catch (error) {
		const apiError = toApiError(error)
		failureCode = apiError.code
		reportApiServerError({
			label: 'open-api-operation-failed',
			apiError,
			error,
			operationId: input.operationId,
		})
		// Marks Kody's own error so the CLI never mistakes an upstream JSON
		// error response for a gateway failure.
		apiError.headers[gatewayFetchErrorHeaderName] = apiError.code
		throw apiError
	} finally {
		input.waitUntil(
			recordUsage(
				input.env,
				{
					userId: personalOrgIdForPerson(input.ctx.callerContext.user),
					eventType: 'api_call',
					entityId: capabilityProxyObservationEntityId({
						baseEntityId: input.operationId,
						outcome,
						failureCode,
					}),
					durationMs: Date.now() - input.startedAt,
					outcome,
					...usageAttributionFieldsFromRequest(input.ctx.callerContext.request),
				},
				{ waitUntil: input.waitUntil },
			),
		)
	}
}

/**
 * Serve `api.kody.codes`: `GET /openapi.json` and the `/v1` operations.
 * Called by the `KodyApi` entrypoint after the edge worker has applied
 * rate limits, header stripping, and size caps.
 */
export async function handleOpenApiRequest(input: {
	request: Request
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
	loopbackExports?: Cloudflare.Exports
}): Promise<Response> {
	const url = new URL(input.request.url)
	const serverTiming: Array<ServerTimingEntry> = []
	let hop: { binding: HopDiagnosticBinding; hopId: string } | undefined
	const onHopDiagnostic = (binding: HopDiagnosticBinding) => {
		hop = { binding, hopId: newHopDiagnosticId(binding.owner.runId) }
	}
	let executeTrace: ExecuteRequestTrace | undefined
	const finishHop = (response: Response) => {
		executeTrace?.finish(true)
		if (!hop) return response
		const { binding, hopId } = hop
		const correlated = new Response(response.body, response)
		correlated.headers.set(hopDiagnosticHeader, hopId)
		input.waitUntil(
			emitHopDiagnostic(input.env, binding, hopId, response.status).catch(
				(error: unknown) => reportHandledError('emit-hop-diagnostic', error),
			),
		)
		return correlated
	}
	try {
		if (url.pathname === openApiDocumentPath) {
			if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
				throw new ApiError({
					status: 405,
					code: 'method_not_allowed',
					message: 'Use GET.',
					headers: { Allow: 'GET, HEAD' },
				})
			}
			const { text, etag } = await openApiResponseBody(url.origin)
			const headers = { 'Cache-Control': 'public, max-age=300', ETag: etag }
			if (
				ifNoneMatchMatches(input.request.headers.get('If-None-Match'), etag)
			) {
				return new Response(null, { status: 304, headers })
			}
			return new Response(text, {
				headers: { ...headers, 'Content-Type': 'application/json' },
			})
		}
		if (url.pathname === '/' && input.request.method === 'GET') {
			return json({
				name: 'Kody API',
				version: kodyApiVersion,
				openapi: `${url.origin}${openApiDocumentPath}`,
			})
		}
		if (isExecutionContextKeyRoute(input.request.method, url.pathname)) {
			return await handleExecutionContextKeyRoute({ ...input, url })
		}
		if (isPublishBuildRoute(input.request.method, url.pathname)) {
			return await handlePublishBuildRoute({ ...input, url })
		}
		const preview = await handlePackagePreviewApi({ ...input, url })
		if (preview) return preview
		if (url.pathname.startsWith('/v1/publish-builders/')) {
			const artifact = await servePublishBuilderArtifact(
				input.request,
				url,
				input.env.ASSETS,
			)
			if (artifact) return artifact
		}
		if (isLocalExecutePackageWasmRoute(url.pathname)) {
			return await handleLocalExecutePackageWasmRoute({ ...input, url })
		}
		const match = matchApiRoute(input.request.method, url.pathname)
		if (match.kind === 'match' && match.operation.operationId === 'execute') {
			executeTrace = startExecuteRequest(input.request)
		}
		const response = await handleOperation(
			{
				...input,
				url,
				serverTiming,
				onHopDiagnostic,
			},
			match,
			executeTrace,
		)
		return finishHop(response)
	} catch (error) {
		const apiError = toApiError(error)
		reportApiServerError({
			label: 'open-api-request-failed',
			apiError,
			error,
			path: url.pathname,
		})
		// Auth and routing failures on the streaming gateway hop are Kody's
		// own errors too, so mark them like the handler's.
		const isGatewayFetch = url.pathname === capabilityProxyGatewayFetchPath
		if (isGatewayFetch) {
			apiError.headers[gatewayFetchErrorHeaderName] = apiError.code
		}
		if (
			url.pathname.startsWith('/v1/capability-proxy/') &&
			serverTiming.length
		) {
			const header =
				isGatewayFetch && input.request.headers.has(ecpSignatureHeader)
					? ecpGatewayHopTimingHeader
					: 'Server-Timing'
			apiError.headers[header] = formatServerTimingHeader(serverTiming)
		}
		if (
			input.env.SENTRY_ENVIRONMENT === 'production' &&
			isExecutePath(url.pathname)
		) {
			apiError.message = await withIncidentNote(apiError.message)
		}
		return finishHop(apiErrorResponse(apiError))
	} finally {
		executeTrace?.finish(false)
	}
}
