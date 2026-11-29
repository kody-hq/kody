// effect-edge: Open API route and isolate memo callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	handleLocalExecutePackageWasmRoute,
	isLocalExecutePackageWasmRoute,
} from './local-execute-package-wasm-route.ts'
import { readClientCapabilities } from './client-capabilities.ts'
import {
	formatServerTimingHeader,
	recordServerTimingPhase,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import {
	guestClaimCapabilityName,
	guestClaimFinishCapabilityName,
	guestPhase,
} from '#worker/guest/guest-accounts.ts'
import { guestRestrictionError } from '#worker/guest/guest-policy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	assertAccountWritableDb,
	withAccountWriteLease,
} from '#worker/account/deletion-state.ts'
import { getStaticRegistry } from '#mcp/capabilities/registry.ts'
import { redeemCliCredentialBootstrap } from '#worker/api-tokens/cli-credential-bootstrap.ts'
import {
	recordUsage,
	usageAttributionFieldsFromRequest,
} from '#worker/usage/record-usage.ts'
import { authenticateApiRequest } from './authenticate.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import {
	handleExecutionContextKeyRoute,
	isExecutionContextKeyRoute,
} from '#worker/execution-contexts/key-routes.ts'
import type { ApiInvocationContext } from './context.ts'
import {
	handlePublishBuildRoute,
	isPublishBuildRoute,
} from '#worker/publish-offload/http.ts'
import {
	buildOpenApiDocument,
	kodyApiVersion,
	resolveApiOperation,
} from './document.ts'
import {
	ApiError,
	apiErrorResponse,
	invalidRequest,
	notFound,
	toApiError,
} from './errors.ts'
import {
	authorizeSurface,
	type SurfacePermission,
	surfacePermissionList,
} from '#worker/authorization/authorize.ts'
import {
	capabilityProxyObservationEntityId,
	invokeApiOperation,
	isCapabilityProxyOperation,
	operationAllowsCliOauth,
	isCliCredentialBootstrapRedeemOperation,
} from './invoke.ts'
import {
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
	isCapabilityProxyGatewayFetchOperation,
	matchApiRoute,
	type ApiOperation,
} from './operations.ts'
import { maxApiRequestBodyBytes } from './api-body-limits.ts'
import {
	mergeApiParams,
	readJsonBody,
	readQueryParams,
} from './request-params.ts'
import { bootstrapRedeemInputSchema } from './token-operations.ts'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

export const openApiDocumentPath = '/openapi.json'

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
	runEdge(
		Effect.gen(function* () {
			const document = yield* legacy('open-api.buildDocument', () =>
				buildOpenApiDocument({ serverUrl }),
			)
			const text = JSON.stringify(document)
			const digest = yield* legacy('open-api.digestDocument', () =>
				sha256Hex(text),
			)
			return { text, etag: `"${digest}"` }
		}),
	),
)

function enqueueApiUsage(
	env: Env,
	event: Parameters<typeof recordUsage>[1],
	waitUntil: (promise: Promise<unknown>) => void,
) {
	waitUntil(
		runEdge(
			legacy('open-api.recordUsage', () =>
				recordUsage(env, event, { waitUntil }),
			),
		),
	)
}

const timePhase = Effect.fn('open-api.timePhase')(function* <A, E>(
	timings: Array<ServerTimingEntry>,
	name: string,
	run: Effect.Effect<A, E>,
): Effect.fn.Return<A, E> {
	const startedAt = yield* Clock.currentTimeMillis
	return yield* run.pipe(
		Effect.onExit(() =>
			Effect.gen(function* () {
				const endedAt = yield* Clock.currentTimeMillis
				recordServerTimingPhase(timings, { name, startedAt, endedAt })
			}),
		),
	)
})

/**
 * RFC 9110 If-None-Match: `*` or 1#entity-tag. Opaque tags are quoted and may
 * contain commas, so the list is not split on every comma. Weak and strong
 * tags compare by opaque value.
 */
function etagMatches(ifNoneMatch: string | null, etag: string) {
	if (!ifNoneMatch) return false
	const trimmed = ifNoneMatch.trim()
	if (trimmed === '*') return true
	const target = etag.trim().replace(/^W\//, '')
	for (const match of trimmed.matchAll(/(?:W\/)?"[^"]*"/g)) {
		if (match[0].replace(/^W\//, '') === target) return true
	}
	return false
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

const readOperationParams = Effect.fn('open-api.readOperationParams')(
	function* (input: {
		request: Request
		url: URL
		match: Extract<ReturnType<typeof matchApiRoute>, { kind: 'match' }>
		inputSchema: Record<string, unknown>
	}) {
		if (apiOperationUsesQueryInputs(input.match.operation.method)) {
			return yield* Effect.try({
				try: () =>
					mergeApiParams(
						input.match.pathParams,
						readQueryParams(input.url.searchParams, input.inputSchema),
					),
				catch: (error) => error,
			})
		}
		const maxBytes = maxApiRequestBodyBytes
		const body = yield* readJsonBody(input.request, maxBytes)
		switch (body.kind) {
			case 'too_large':
				return yield* Effect.fail(
					new ApiError({
						status: 413,
						code: 'payload_too_large',
						message: `Request body is ${body.byteLength} bytes; the maximum is ${maxBytes} bytes.`,
					}),
				)
			case 'unsupported_media_type':
				return yield* Effect.fail(
					new ApiError({
						status: 415,
						code: 'unsupported_media_type',
						message: 'Request body must be application/json.',
					}),
				)
			case 'ok':
				return yield* Effect.try({
					try: () => mergeApiParams(input.match.pathParams, body.body),
					catch: (error) => error,
				})
			default: {
				const exhaustive: never = body
				return yield* Effect.fail(
					new Error(`Unexpected body result: ${String(exhaustive)}`),
				)
			}
		}
	},
)

const handleOperation = Effect.fn('open-api.handleOperation')(
	function* (input: {
		request: Request
		url: URL
		env: Env
		appOrigin: string
		waitUntil: (promise: Promise<unknown>) => void
		loopbackExports?: Cloudflare.Exports
	}) {
		const match = matchApiRoute(input.request.method, input.url.pathname)
		switch (match.kind) {
			case 'not_found':
				return yield* Effect.fail(
					notFound(
						`No route for ${input.request.method} ${input.url.pathname}. See ${openApiDocumentPath}.`,
					),
				)
			case 'method_not_allowed':
				return yield* Effect.fail(
					new ApiError({
						status: 405,
						code: 'method_not_allowed',
						message: `Method ${input.request.method} is not allowed here.`,
						headers: { Allow: match.allow.join(', ') },
					}),
				)
			case 'match':
				break
			default: {
				const exhaustive: never = match
				return yield* Effect.fail(
					new Error(`Unexpected route match: ${String(exhaustive)}`),
				)
			}
		}
		const startedAt = yield* Clock.currentTimeMillis
		const matchedOperation = match.operation

		// ADR 0056: CLI bootstrap redeem is code-authenticated only (no Bearer).
		if (isCliCredentialBootstrapRedeemOperation(matchedOperation)) {
			if (input.request.headers.get('Authorization')) {
				return yield* Effect.fail(
					invalidRequest(
						'Do not send Authorization on bootstrap redeem; the one-shot code is the credential.',
					),
				)
			}
			const resolved = resolveApiOperation(
				matchedOperation,
				yield* legacy('open-api.getStaticRegistry', getStaticRegistry),
			)
			const params = yield* readOperationParams({
				request: input.request,
				url: input.url,
				match,
				inputSchema: resolved.inputSchema,
			})
			const redeemInput = yield* Effect.try({
				try: () => parseNativeInput(bootstrapRedeemInputSchema, params),
				catch: (error) => error,
			})
			const redeemed = yield* legacy(
				'open-api.redeemCliCredentialBootstrap',
				() =>
					redeemCliCredentialBootstrap({
						db: input.env.APP_DB,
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
					}),
			)
			const durationMs = (yield* Clock.currentTimeMillis) - startedAt
			enqueueApiUsage(
				input.env,
				{
					userId: redeemed.userId,
					eventType: 'api_call',
					entityId: matchedOperation.operationId,
					durationMs,
					outcome: 'success',
				},
				input.waitUntil,
			)
			const result = { ...redeemed.token, login_org: redeemed.loginOrg }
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

		const recordCapabilityProxyObservation = Effect.fn(
			'open-api.recordCapabilityProxyObservation',
		)(function* (observation: {
			userId: OwnerId
			failureCode: string
			request?: Parameters<typeof usageAttributionFieldsFromRequest>[0]
		}) {
			if (!isCapabilityProxyOperation(matchedOperation)) return
			const durationMs = (yield* Clock.currentTimeMillis) - startedAt
			enqueueApiUsage(
				input.env,
				{
					userId: observation.userId,
					eventType: 'api_call',
					entityId: capabilityProxyObservationEntityId({
						baseEntityId: matchedOperation.operationId,
						outcome: 'error',
						failureCode: observation.failureCode,
					}),
					durationMs,
					outcome: 'error',
					...usageAttributionFieldsFromRequest(observation.request),
				},
				input.waitUntil,
			)
		})

		// Phases on the response, so a slow call shows where its time went.
		const serverTiming: Array<ServerTimingEntry> = []
		const ctx = yield* timePhase(
			serverTiming,
			'auth',
			legacy('open-api.authenticateApiRequest', () =>
				authenticateApiRequest({
					...input,
					// CLI `kody login` OAuth is accepted on local-execute routes (older
					// CLIs) and on POST /v1/tokens/device (mint a device kody_at_).
					// Other Open API ops stay `kody_at_`-only (ADR 0053/0055).
					allowMcpOauth: operationAllowsCliOauth(matchedOperation),
					allowExecutionContextLease:
						isCapabilityProxyOperation(matchedOperation),
				}),
			),
		).pipe(
			Effect.tapError((error) => {
				const apiError = toApiError(error)
				return apiError instanceof ApiError && apiError.meteringUserId
					? recordCapabilityProxyObservation({
							userId: apiError.meteringUserId,
							failureCode: apiError.code,
						})
					: Effect.void
			}),
		)
		if (input.loopbackExports) ctx.loopbackExports = input.loopbackExports
		ctx.clientIp = getRequestIp(input.request)
		ctx.clientCapabilities = readClientCapabilities(input.request.headers)
		const resolved = resolveApiOperation(
			matchedOperation,
			yield* legacy('open-api.getStaticRegistry', getStaticRegistry),
		)
		// Authorize before param parse so under-scoped tokens get 403
		// insufficient_scope instead of 400 parse errors. CapabilityProxy
		// preflight failures meter here (one event); invoke still meters the hop
		// after params are accepted.
		yield* timePhase(
			serverTiming,
			'authorize',
			legacy('open-api.authorizeSurface', () =>
				authorizeSurface(
					{ env: ctx.env, request: ctx.callerContext.request },
					resolved.permission,
				),
			),
		).pipe(
			Effect.tapError((error) => {
				const apiError = toApiError(error)
				return apiError instanceof ApiError
					? recordCapabilityProxyObservation({
							userId: personalOrgIdForPerson(ctx.callerContext.user),
							failureCode: apiError.code,
							request: ctx.callerContext.request,
						})
					: Effect.void
			}),
		)
		if (isCapabilityProxyGatewayFetchOperation(matchedOperation)) {
			return yield* handleCapabilityProxyGatewayFetchStream({
				request: input.request,
				ctx,
				env: input.env,
				waitUntil: input.waitUntil,
				startedAt,
				operationId: matchedOperation.operationId,
				resolved,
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
			const error = yield* legacy('open-api.guestRestrictionError', () =>
				guestRestrictionError({
					env: input.env,
					baseUrl: input.appOrigin,
					personId: ctx.callerContext.user.userId,
					blocked: 'running code and saving changes',
					code: 'guest_claim_required',
				}),
			)
			return yield* Effect.fail(toApiError(error))
		}
		const params = yield* readOperationParams({
			request: input.request,
			url: input.url,
			match,
			inputSchema: resolved.inputSchema,
		})
		const userId = personalOrgIdForPerson(ctx.callerContext.user)
		const run = timePhase(
			serverTiming,
			'operation',
			legacy('open-api.invokeApiOperation', () =>
				invokeApiOperation({
					operationId: matchedOperation.operationId,
					params,
					ctx,
				}),
			),
		)
		const respond = (result: unknown) =>
			json(result, {
				headers: {
					...deprecatedForwardHeaders(matchedOperation),
					'Server-Timing': formatServerTimingHeader(serverTiming),
				},
			})
		const writes = operationNeedsAccountWriteLease(resolved)
		if (!writes) {
			yield* timePhase(
				serverTiming,
				'accountState',
				legacy('open-api.assertAccountWritableDb', () =>
					assertAccountWritableDb(input.env.APP_DB, userId),
				),
			)
			return respond(yield* run)
		}
		return respond(
			yield* legacy('open-api.withAccountWriteLease', () =>
				withAccountWriteLease({
					db: input.env.APP_DB,
					stableUserId: userId,
					holder: `api:${matchedOperation.operationId}`,
					env: input.env,
					write: () => runEdge(run),
				}),
			),
		)
	},
)

const handleCapabilityProxyGatewayFetchStream = Effect.fn(
	'open-api.handleGatewayFetchStream',
)(function* (input: {
	request: Request
	ctx: ApiInvocationContext
	env: Env
	waitUntil: (promise: Promise<unknown>) => void
	startedAt: number
	operationId: string
	resolved: ReturnType<typeof resolveApiOperation>
}) {
	const userId = personalOrgIdForPerson(input.ctx.callerContext.user)
	const run = legacy('open-api.runCapabilityProxyGatewayFetchStream', () =>
		runCapabilityProxyGatewayFetchStream({
			ctx: input.ctx,
			request: input.request,
		}),
	)
	let outcome: 'success' | 'error' = 'error'
	let failureCode: string | null = null
	return yield* Effect.gen(function* () {
		const writes = operationNeedsAccountWriteLease(input.resolved)
		let response: Response
		if (!writes) {
			yield* legacy('open-api.assertAccountWritableDb', () =>
				assertAccountWritableDb(input.env.APP_DB, userId),
			)
			response = yield* run
		} else {
			response = yield* legacy('open-api.withAccountWriteLease', () =>
				withAccountWriteLease({
					db: input.env.APP_DB,
					stableUserId: userId,
					holder: `api:${input.operationId}`,
					env: input.env,
					write: () => runEdge(run),
				}),
			)
		}
		outcome = 'success'
		return response
	}).pipe(
		Effect.catchCause((cause) => {
			const error = Cause.squash(cause)
			const apiError = toApiError(error)
			failureCode = apiError.code
			if (apiError.status >= 500 && !(error instanceof ApiError)) {
				console.error('open-api-operation-failed', input.operationId, error)
			}
			// Marks Kody's own error so the CLI never mistakes an upstream JSON
			// error response for a gateway failure.
			apiError.headers[gatewayFetchErrorHeaderName] = apiError.code
			return Effect.fail(apiError)
		}),
		Effect.onExit(() =>
			Effect.gen(function* () {
				const durationMs = (yield* Clock.currentTimeMillis) - input.startedAt
				enqueueApiUsage(
					input.env,
					{
						userId: personalOrgIdForPerson(input.ctx.callerContext.user),
						eventType: 'api_call',
						entityId: capabilityProxyObservationEntityId({
							baseEntityId: input.operationId,
							outcome,
							failureCode,
						}),
						durationMs,
						outcome,
						...usageAttributionFieldsFromRequest(
							input.ctx.callerContext.request,
						),
					},
					input.waitUntil,
				)
			}),
		),
	)
})

/**
 * Serve `api.kody.codes`: `GET /openapi.json` and the `/v1` operations.
 * Called by the `KodyApi` entrypoint after the edge worker has applied
 * rate limits, header stripping, and size caps.
 */
export function handleOpenApiRequest(input: {
	request: Request
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
	loopbackExports?: Cloudflare.Exports
}): Promise<Response> {
	return runEdge(handleOpenApiRequestEffect(input))
}

const handleOpenApiRequestEffect = Effect.fn('open-api.handleOpenApiRequest')(
	function* (input: Parameters<typeof handleOpenApiRequest>[0]) {
		const url = new URL(input.request.url)
		return yield* Effect.gen(function* () {
			if (url.pathname === openApiDocumentPath) {
				if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
					return yield* Effect.fail(
						new ApiError({
							status: 405,
							code: 'method_not_allowed',
							message: 'Use GET.',
							headers: { Allow: 'GET, HEAD' },
						}),
					)
				}
				const { text, etag } = yield* legacy('open-api.memoizedDocument', () =>
					openApiResponseBody(url.origin),
				)
				const headers = { 'Cache-Control': 'public, max-age=300', ETag: etag }
				if (etagMatches(input.request.headers.get('If-None-Match'), etag)) {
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
				return yield* legacy('open-api.handleExecutionContextKeyRoute', () =>
					handleExecutionContextKeyRoute({ ...input, url }),
				)
			}
			if (isPublishBuildRoute(input.request.method, url.pathname)) {
				return yield* legacy('open-api.handlePublishBuildRoute', () =>
					handlePublishBuildRoute({ ...input, url }),
				)
			}
			if (isLocalExecutePackageWasmRoute(url.pathname)) {
				return yield* legacy(
					'open-api.handleLocalExecutePackageWasmRoute',
					() => handleLocalExecutePackageWasmRoute({ ...input, url }),
				)
			}
			return yield* handleOperation({ ...input, url })
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)
					const apiError = toApiError(error)
					if (apiError.status >= 500 && !(error instanceof ApiError)) {
						console.error('open-api-request-failed', url.pathname, error)
					}
					// Auth and routing failures on the streaming gateway hop are Kody's
					// own errors too, so mark them like the handler's.
					if (url.pathname === '/v1/capability-proxy/gateway-fetch') {
						apiError.headers[gatewayFetchErrorHeaderName] = apiError.code
					}
					return apiErrorResponse(apiError)
				}),
			),
		)
	},
)
