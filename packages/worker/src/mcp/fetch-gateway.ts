// effect-edge: WorkerEntrypoint fetch RPC and waitUntil callbacks
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { captureAsyncContext } from './effect-async-context.ts'
import { WorkerEntrypoint } from 'cloudflare:workers'
import {
	gatewayErrorResponse,
	withoutForgedGatewayErrorHeader,
} from '#mcp/sandbox-rpc-outcome.ts'
import {
	redactEchoedSecrets,
	redactEchoedSecretsInError,
	withLanding,
	withResponseHeaders,
} from '#mcp/secrets/echo-redaction.ts'
import {
	createOutboundFetchDeadline,
	outboundFetchIdleTimeoutMs,
	type OutboundFetchDeadline,
} from '#mcp/outbound-fetch-deadline.ts'
import {
	runAsSandboxCall,
	type UnboundSandboxCall,
} from '#mcp/secrets/secret-authority.ts'
import { runInFeatureFlagExecution } from '#worker/feature-flags/execution-scope.ts'
import { credentialClientHeaderName } from '#worker/credentials/credential-client-header.ts'
import { sealTokenResponse } from '#worker/credentials/sealed-token.ts'
import { withPathSegmentEncodingWarning } from '#mcp/secrets/path-segment-encoding-warning.ts'
import {
	applyCredentialClientPlacement,
	resolveCredentialClientPlacement,
	withCredentialClientHint,
	withoutCodePlacement,
} from './credential-client-gateway.ts'
import { CredentialClientError } from '#worker/credentials/credential-client.ts'
import { CredentialLoginRetryLaterError } from '#worker/credentials/credential-request.ts'
import { recordRetriedLoginSession } from '#worker/credentials/login-session-store.ts'
import type { StorageContext } from '#mcp/storage.ts'
import {
	billedOrgIdOf,
	type RequestContext,
} from '@kody-internal/shared/request-context.ts'
import {
	createPackageAppVisitorPersonalRequest,
	type PackageAppAuthorityScope,
	type PackageAppVisitorGrantScope,
} from '#worker/package-runtime/package-app-authority.ts'
import { consumeDailyEntitlement } from '#worker/entitlements/service.ts'
import {
	recordUsage,
	usageAttributionFieldsFromRequest,
	type UsageEnv,
} from '#worker/usage/record-usage.ts'
import {
	packageAppVisitTicketHeaderName,
	requestContextFromVisitClaims,
	verifyPackageAppVisitTicket,
} from '#worker/package-runtime/package-app-visit-ticket.ts'
import { normalizeChangedIntrinsicNames } from '#worker/package-runtime/intrinsic-change-detector-source.ts'
import { kodyDevOutboundFetch } from '#worker/package-runtime/kody-dev-simulation.ts'
import { isPublicFetchHostname } from '#mcp/events/ssrf.ts'
import { resolveGatewayPackageStamp } from '#worker/credentials/package-stamp.ts'
import type { CredentialCallMapJson } from '#worker/credentials/credential-call-map.ts'
import {
	asCallerFacingBodyFillError,
	expandAsPackageAppAuthority,
} from '#mcp/secrets/legacy-placeholder-gateway.ts'
export {
	expandSecretPlaceholders,
	GatewayCredentialUnavailableError,
	isPlaceholderAuthorityFailure,
	secretResolutionHeaderName,
} from '#mcp/secrets/legacy-placeholder-gateway.ts'
export { resolveGatewayPackageStamp } from '#worker/credentials/package-stamp.ts'

type FetchGatewayProps = {
	baseUrl: string
	userId: OwnerId | null
	/**
	 * Acting user's account email when the caller context carries one.
	 * Backs the entitlement plan lookup for the outbound-fetch quota;
	 * when absent, the gateway reverse-resolves the account from the
	 * stable userId so the caller's real plan still binds.
	 */
	email: string | null
	/** The run's request; sealed secret providers inherit it. */
	request: RequestContext | null
	storageContext: StorageContext | null
	/**
	 * Bundler/host provenance ids that may be named as secret authority
	 * (run package plus static/dynamic deps). Same set as
	 * `collectPackageStorageGrantIds`. Omitted outside bundled runs.
	 */
	grantedSecretAuthorityPackageIds?: ReadonlyArray<string>
	/**
	 * CapabilityProxy / CLI `--local`: the package id the client claims, after
	 * the proxy verified `package:execute`. It binds package-scoped buckets and
	 * package rules but never skips the actor's Use (`claimed` stamp). Hosted
	 * runs leave this unset; their `storageContext.packageId` and grant set are
	 * attested.
	 */
	claimedPackageId?: string | null
	/**
	 * Trusted per-package binding (GHSA-5fv3). The host mints one gateway
	 * binding per package in the run's grant set and sets this prop on it;
	 * only that package's module-bound `fetch` holds the binding. Package
	 * secret identity comes from this host-set prop, never from a request
	 * header or any value sandbox code can set, read, replace, or nest.
	 * Must name a package in `grantedSecretAuthorityPackageIds`.
	 */
	boundPackageId?: string | null
	/** Shared globals a package app's bound fetch reported as changed. */
	changedIntrinsics?: ReadonlyArray<string> | null
	/**
	 * The run (or CapabilityProxy credential) `credential()` client handles
	 * must be bound to. Without it, a client fetch is refused.
	 */
	credentialClientBinding?: string | null
	/**
	 * Host-validated picks, used only for the legacy compatibility period.
	 * Permanent: rows written before this field existed keep null; there is no backfill.
	 */
	legacyCredentialPicks?: CredentialCallMapJson | null
	/**
	 * Package-app runs only (ADR 0068 amendment 2026-10-24): placeholders
	 * resolve as the app's runs-as person, and `credential()` handles carry
	 * who they act as. `request` stays the visitor for usage attribution.
	 */
	packageAppAuthority?: {
		scope: PackageAppAuthorityScope
		grantScope: PackageAppVisitorGrantScope | null
	} | null
	/**
	 * An outside-org visitor's own request, from an executor-only visit
	 * ticket. Only resolves their executor credential handles; `request`
	 * stays null so nothing else acts as them.
	 */
	executorVisitorRequest?: RequestContext | null
	/**
	 * Per-run HMAC key for package-scoped `packageSecrets.get` placeholders
	 * (GHSA-5fv3). Omitted outside bundled sandbox runs.
	 */
	packageSecretRefKey?: string | null
	/**
	 * One id per execution: its gateway calls reuse feature-flag reads (see
	 * `runInFeatureFlagExecution`), and the next execution reads again.
	 */
	executionId?: string | null
	/**
	 * Package-app runs only: audience used to verify a per-request visit
	 * ticket. Omitted outside package-app serving.
	 */
	visitAudience?: {
		host: string
		packageId: string
		kodyId: string
		sourceId: string
		publishedCommit: string | null
	} | null
}
export type { FetchGatewayProps }

/** Bindings every gateway fetch needs: secrets, quota, and usage metering. */
export type FetchGatewayEnv = Pick<
	Env,
	'APP_DB' | 'SECRET_STORE_KEY' | 'USER_METER'
> &
	Partial<Pick<Env, 'KODY_DEV_MOCK_SECRETS' | 'KODY_DEV_OUTBOUND_URL'>> &
	UsageEnv

/**
 * Overall deadline for one gateway fetch, from sending the upstream request
 * (after quota and placeholder expansion) until the response body ends (time
 * to headers included), on every surface. The run
 * budget of the calling sandbox still applies on top, so a 90s execute stops
 * its fetches at 90s. A body that goes quiet stops sooner, after
 * {@link outboundFetchIdleTimeoutMs} without bytes. A tighter caller
 * `AbortSignal` also wins.
 */
export const outboundFetchTimeoutMs = 5 * 60_000

const applyPackageAppVisitTicketToGateway = Effect.fn(
	'mcp.applyPackageAppVisitTicketToGateway',
)(function* (input: {
	env: FetchGatewayEnv
	props: FetchGatewayProps
	request: Request
	globalFetch?: typeof fetch
	waitUntil?: (promise: Promise<unknown>) => void
	timeoutMs?: number
	idleTimeoutMs?: number
}) {
	const ticket = input.request.headers.get(packageAppVisitTicketHeaderName)
	if (!ticket) {
		if (!input.props.visitAudience) return input
		// A warm Dynamic Worker may keep the first visitor's gateway props.
		// Ticketless package-app fetch is anonymous and must not inherit that
		// request or credential binding.
		return {
			...input,
			props: {
				...input.props,
				request: null,
				executorVisitorRequest: null,
				credentialClientBinding: null,
			},
		}
	}
	const audience = input.props.visitAudience
	if (!audience) {
		return yield* Effect.fail(
			new Error('Package app visit ticket is not valid.'),
		)
	}
	const claims = yield* legacy('verifyPackageAppVisitTicket', () =>
		verifyPackageAppVisitTicket({
			env: input.env,
			ticket,
			audience,
		}),
	)
	const headers = new Headers(input.request.headers)
	headers.delete(packageAppVisitTicketHeaderName)
	if (!claims.visitor) {
		// An anonymous ticket names nobody: the fetch stays anonymous and only
		// gains this request's credential-client binding.
		return {
			...input,
			request: new Request(input.request, { headers }),
			props: {
				...input.props,
				request: null,
				executorVisitorRequest: null,
				credentialClientBinding: claims.credentialClientBinding,
			},
		}
	}
	return {
		...input,
		request: new Request(input.request, { headers }),
		props: {
			...input.props,
			email: claims.owner.email,
			request: claims.executorOnly
				? null
				: requestContextFromVisitClaims(claims),
			executorVisitorRequest: claims.executorOnly
				? yield* legacy('createPackageAppVisitorPersonalRequest', () =>
						createPackageAppVisitorPersonalRequest({
							db: input.env.APP_DB,
							visitor: claims.visitor!,
						}),
					)
				: null,
			credentialClientBinding: claims.credentialClientBinding,
		},
	}
})

export class KodyFetchGateway extends WorkerEntrypoint<Env, FetchGatewayProps> {
	/** Refusals come back as a marked response; see `sandbox-rpc-outcome.ts`. */
	fetch(request: Request) {
		return this.gatewayFetch(request, this.ctx.props?.changedIntrinsics)
	}

	/**
	 * A package-bound fetch from a run whose shared globals changed since the
	 * sandbox started. The names are recorded, never acted on.
	 */
	fetchWithChangedIntrinsics(request: Request, changed: unknown) {
		return this.gatewayFetch(request, normalizeChangedIntrinsicNames(changed))
	}

	private gatewayFetch(
		request: Request,
		changedIntrinsics: ReadonlyArray<string> | null | undefined,
	) {
		const props = this.ctx.props
		const surface = props?.packageAppAuthority ? 'app' : 'hosted'
		const boundPackageId = props?.boundPackageId?.trim() || null
		// Run code reaches this entrypoint. Only the per-package binding
		// says which package's code is fetching.
		const unboundCall: UnboundSandboxCall | null = boundPackageId
			? null
			: {
					surface,
					pattern: 'shared_fetch',
					loadedPackageIds: props?.grantedSecretAuthorityPackageIds ?? null,
				}
		return runAsSandboxCall(
			unboundCall,
			() =>
				runEdge(
					executeGatewayFetch({
						env: this.env,
						props,
						request,
						waitUntil: (promise) => this.ctx.waitUntil(promise),
					}).pipe(
						Effect.map(withoutForgedGatewayErrorHeader),
						Effect.catchCause((cause) =>
							Effect.succeed(gatewayErrorResponse(Cause.squash(cause))),
						),
					),
				),
			boundPackageId && changedIntrinsics?.length
				? { surface, packageId: boundPackageId, changedIntrinsics }
				: null,
		)
	}
}

export const gatewayWithoutRunContextMessage =
	'Outbound fetch has no run context: fetch() was called outside the run that owns it (for example from a detached callback or inside AsyncLocalStorage.run(null)), so it was refused.'

/** The executor's shared `globalOutbound` gateway is minted with empty props. */
function hasRunContext(props: FetchGatewayProps | undefined) {
	return typeof props?.baseUrl === 'string'
}

/**
 * Check the URL hostname before each explicit fetch by the gateway, including
 * login retries and redirects it follows itself. This does not inspect DNS
 * results or redirects followed inside the underlying fetch. Dev mocks skip it.
 */
type GatewayFetch = (request: Request) => Effect.Effect<Response, unknown>

function gatewayFetcher(
	fetcher: typeof fetch,
	allowDevHosts: boolean,
): GatewayFetch {
	return (request) =>
		Effect.suspend(() => {
			const url = new URL(request.url)
			if (!allowDevHosts && !isPublicFetchHostname(url.hostname)) {
				return Effect.fail(
					new Error(
						`Outbound fetch to "${url.hostname}" was refused: sandbox fetch only reaches public hosts, not loopback, private, link-local, or reserved addresses.`,
					),
				)
			}
			return outbound('mcp.gateway.fetch', () => fetcher(request), {
				timeout: 'Infinity',
			}).pipe(Effect.mapError(outboundCause))
		})
}

export const executeGatewayFetch = Effect.fn('mcp.executeGatewayFetch')(
	function* (input: {
		env: FetchGatewayEnv
		props: FetchGatewayProps
		request: Request
		globalFetch?: typeof fetch
		waitUntil?: (promise: Promise<unknown>) => void
		/** Override {@link outboundFetchTimeoutMs}. Tests use short values. */
		timeoutMs?: number
		/** Override {@link outboundFetchIdleTimeoutMs}. Tests use short values. */
		idleTimeoutMs?: number
	}): Effect.fn.Return<Response, unknown> {
		if (!hasRunContext(input.props)) {
			return yield* Effect.fail(new Error(gatewayWithoutRunContextMessage))
		}
		const inExecution = runInFeatureFlagExecution(
			input.props.executionId,
			captureAsyncContext,
		)
		return yield* fetchThroughGateway(input, inExecution)
	},
)

const fetchThroughGateway = Effect.fn('mcp.fetchThroughGateway')(function* (
	input: Parameters<typeof executeGatewayFetch>[0],
	inExecution: <A>(run: () => A) => A,
): Effect.fn.Return<Response, unknown> {
	const resolved = yield* applyPackageAppVisitTicketToGateway(input)
	const devOutboundFetch = resolved.globalFetch
		? null
		: kodyDevOutboundFetch(resolved.env)
	const globalFetch = gatewayFetcher(
		devOutboundFetch ?? resolved.globalFetch ?? fetch,
		devOutboundFetch !== null,
	)
	const startedAtMs = yield* Clock.currentTimeMillis
	let response: Response | undefined
	let deadline: OutboundFetchDeadline | undefined
	let logout: (() => Promise<void>) | undefined
	let streamingResponse = false
	let meteredEntityId = readMeteredRequestHostname(resolved.request.url, null)
	input = resolved

	const result = yield* Effect.gen(function* () {
		// Daily outbound-fetch quota: every sandbox fetch leaves through
		// this gateway, so the atomic counter here bounds cost abuse and
		// third-party hammering from user code. Consumed before secret
		// expansion so over-limit requests never resolve secrets.
		// A visit from another org to an internal app charges the visiting
		// org's quota and meter (ADR 0095).
		const billedUserId = billedOrgIdOf(input.props.request, input.props.userId)
		if (billedUserId) {
			// Without an email the plan resolves from the billed org row
			// itself, so team orgs and converted orgs bill their own plan.
			const email =
				billedUserId === input.props.userId ? input.props.email : null
			yield* legacy('consumeDailyEntitlement', () =>
				consumeDailyEntitlement({
					db: input.env.APP_DB,
					env: input.env,
					userId: billedUserId,
					email,
					resource: 'outbound_fetches_per_day',
				}),
			)
		}
		const credentialClientToken = input.request.headers.get(
			credentialClientHeaderName,
		)
		const packageStamp =
			credentialClientToken === null
				? null
				: resolveGatewayPackageStamp(input.props)
		let credentialClient =
			credentialClientToken === null
				? null
				: yield* inExecution(() =>
						resolveCredentialClientPlacement({
							env: input.env,
							props: input.props,
							token: credentialClientToken,
							request: input.request,
							registerLogout: (cleanup) => {
								logout = cleanup
							},
							...(packageStamp?.kind === 'attested' &&
							input.props.boundPackageId
								? { attestedPackageId: packageStamp.packageId }
								: {}),
						}),
					)
		const codeRequest = credentialClient
			? withoutCodePlacement(input.request, credentialClient.placement)
			: input.request
		const isApprovedRequestPlacement =
			credentialClient?.placement.kind === 'body' ||
			credentialClient?.placement.kind === 'path' ||
			credentialClient?.placement.kind === 'composition' ||
			credentialClient?.placement.kind === 'single-request-login'
		const expanded = isApprovedRequestPlacement
			? {
					request: codeRequest,
					substitutedValues: [],
					bodyFillDone: undefined,
					deferRedirectFollow: false,
					pathSegmentEncodedNames: [],
					mintedWith: [],
					usedLegacyPlaceholders: () => false,
				}
			: yield* legacy('expandAsPackageAppAuthority', () =>
					inExecution(() =>
						expandAsPackageAppAuthority({
							request: codeRequest,
							props: input.props,
							env: input.env,
							waitUntil: input.waitUntil,
						}),
					),
				)
		const { bodyFillDone, deferRedirectFollow } = expanded
		let transformed = expanded.request
		let substitutedValues = expanded.substitutedValues
		const pathSegmentEncodedNames = expanded.pathSegmentEncodedNames
		if (credentialClient) {
			transformed = applyCredentialClientPlacement(
				transformed,
				credentialClient.placement,
				codeRequest,
			)
			substitutedValues = [
				...substitutedValues,
				...credentialClient.substitutedValues,
			]
		}
		meteredEntityId = readMeteredRequestHostname(
			input.request.url,
			transformed.url,
		)
		const activeDeadline = yield* createOutboundFetchDeadline({
			totalMs: input.timeoutMs ?? outboundFetchTimeoutMs,
			idleMs: input.idleTimeoutMs ?? outboundFetchIdleTimeoutMs,
			callerSignal: transformed.signal,
		})
		deadline = activeDeadline
		response = yield* Effect.gen(function* () {
			// Do not track until after optional redirect follow: cancelling a
			// tracked 3xx body would settle the outbound deadline and leave
			// later hops without idle/overall timeouts.
			let upstream = yield* globalFetch(
				new Request(transformed, { signal: activeDeadline.signal }),
			)
			// Body placeholders may resolve while the upload streams; wait so
			// echo redaction and redirect policy see every substituted value.
			if (bodyFillDone)
				yield* outbound('mcp.gateway.bodyFill', () => bodyFillDone, {
					timeout: 'Infinity',
				}).pipe(Effect.mapError(outboundCause))
			if (credentialClient) {
				substitutedValues = [
					...expanded.substitutedValues,
					...credentialClient.substitutedValues,
				]
			}
			if (isApprovedRequestPlacement && credentialClient) {
				if (isRedirectStatus(upstream.status)) {
					yield* Effect.forkDetach(
						cancelUpstreamBody(upstream).pipe(Effect.ignore),
						{ startImmediately: true },
					)
					return yield* Effect.fail(
						new CredentialClientError({
							code: 'invalid_request',
							message:
								'The approved credential placement does not follow redirects.',
							retryWith: [],
						}),
					)
				}
				if (
					(credentialClient.placement.kind === 'body' ||
						credentialClient.placement.kind === 'composition') &&
					credentialClient.placement.sealed
				) {
					// Do not return even transformed or encoded ciphertext echoes.
					yield* Effect.forkDetach(
						cancelUpstreamBody(upstream).pipe(Effect.ignore),
						{ startImmediately: true },
					)
					upstream = new Response(null, { status: upstream.status })
				}
			}
			// A login session a host refused gets one fresh session and one
			// retry, through the same door (host and placement re-checked).
			// Only a request with no body can be replayed.
			if (
				upstream.status === 401 &&
				credentialClient?.login &&
				credentialClientToken !== null &&
				input.request.body === null
			) {
				// While the login's exchange cools down after a recent failure or
				// a repeated 401, the host's 401 is returned instead.
				const rejectedLoginSessionId = credentialClient.login.sessionId
				const retried = yield* inExecution(() =>
					resolveCredentialClientPlacement({
						env: input.env,
						props: input.props,
						token: credentialClientToken,
						request: input.request,
						rejectedLoginSessionId,
					}),
				).pipe(
					Effect.catch((error) =>
						isLoginRetryLater(error)
							? Effect.succeed(null)
							: Effect.fail(error),
					),
				)
				if (retried) {
					yield* cancelUpstreamBody(upstream)
					substitutedValues = [
						...substitutedValues,
						...retried.substitutedValues,
					]
					credentialClient = retried
					transformed = applyCredentialClientPlacement(
						expanded.request,
						retried.placement,
						codeRequest,
					)
					upstream = yield* globalFetch(
						new Request(transformed, { signal: activeDeadline.signal }),
					)
					const retriedSessionId = retried.login?.sessionId
					if (retriedSessionId) {
						yield* legacy('recordRetriedLoginSession', () =>
							recordRetriedLoginSession(input.env, {
								sessionId: retriedSessionId,
								rejected: upstream.status === 401,
							}),
						).pipe(Effect.ignore)
					}
				}
			}
			// Credential-bearing requests stay on redirect=manual (fail closed).
			// Ordinary bodies that used manual only so mid-stream fills could be
			// observed still get Fetch-like follow for redirects that do not
			// replay a body (no whole-upload buffer).
			if (
				deferRedirectFollow &&
				substitutedValues.length === 0 &&
				isRedirectStatus(upstream.status)
			) {
				upstream = yield* followRedirectsWithoutCredentialReplay({
					response: upstream,
					request: transformed,
					fetch: globalFetch,
					signal: activeDeadline.signal,
				})
			}
			const tracked = activeDeadline.track(upstream)
			response = tracked
			// A token minted with a credential comes back sealed (ADR 0068).
			if (substitutedValues.length > 0 && input.props.userId) {
				const org = input.props.userId
				return yield* legacy('sealTokenResponse', () =>
					sealTokenResponse({
						env: input.env,
						response: tracked,
						requestUrl: transformed.url,
						mintedWith: expanded.mintedWith,
						filledValues: substitutedValues,
						org,
						binding: input.props.credentialClientBinding ?? null,
					}),
				)
			}
			return tracked
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.fail(
					redactEchoedSecretsInError(
						asCallerFacingBodyFillError(Cause.squash(cause)),
						substitutedValues,
					),
				),
			),
		)
		let redacted = withPathSegmentEncodingWarning(
			redactEchoedSecrets(response, substitutedValues),
			pathSegmentEncodedNames,
		)
		const legacyWarningHeader = 'x-kody-legacy-credential-warning'
		if (
			expanded.usedLegacyPlaceholders() ||
			redacted.headers.has(legacyWarningHeader)
		) {
			const headers = new Headers(redacted.headers)
			headers.delete(legacyWarningHeader)
			if (expanded.usedLegacyPlaceholders()) {
				headers.set(
					legacyWarningHeader,
					'Credential placeholders are deprecated. Declare a need and use credential(key).',
				)
			}
			redacted = withResponseHeaders(redacted, headers)
		}
		const result = credentialClient
			? withCredentialClientHint(redacted, credentialClient.shape, {
					providerLabel: credentialClient.providerLabel,
				})
			: redacted
		streamingResponse = result.body !== null
		return result
	}).pipe(
		Effect.catchCause((cause) => {
			deadline?.fail()
			return Effect.fail(asCallerFacingBodyFillError(Cause.squash(cause)))
		}),
		Effect.exit,
	)
	const activeDeadline = deadline as OutboundFetchDeadline | undefined
	const logoutNow = logout as (() => Promise<void>) | undefined
	if (logoutNow) {
		const cleanup = legacy('credentialLoginLogout', logoutNow)
		if (streamingResponse && activeDeadline) {
			const deferredCleanup = activeDeadline.done.pipe(Effect.andThen(cleanup))
			if (input.waitUntil) input.waitUntil(runEdge(deferredCleanup))
			else yield* Effect.forkDetach(deferredCleanup, { startImmediately: true })
		} else {
			yield* cleanup
		}
	}
	const userId = billedOrgIdOf(input.props.request, input.props.userId)
	if (userId) {
		const meteredResponse = response
		// Outcome is settled at headers; duration waits for the body so a
		// streamed response reports how long it stayed open.
		const usage = (activeDeadline?.done ?? Effect.void).pipe(
			Effect.andThen(
				Effect.gen(function* () {
					const durationMs = (yield* Clock.currentTimeMillis) - startedAtMs
					yield* legacy('recordUsage', () =>
						recordUsage(input.env, {
							userId,
							eventType: 'outbound_fetch',
							entityId: meteredEntityId,
							durationMs,
							outcome: meteredResponse ? 'success' : 'error',
							...usageAttributionFieldsFromRequest(input.props.request),
							...(meteredResponse
								? readResponseContentLengthBytes(meteredResponse)
								: {}),
						}),
					)
				}),
			),
		)
		if (input.waitUntil) {
			input.waitUntil(runEdge(usage))
		} else if (!meteredResponse) {
			yield* usage
		} else {
			yield* Effect.forkDetach(usage, { startImmediately: true })
		}
	}
	return yield* result
})

/**
 * The hostname to meter. The gateway refuses a placeholder in the URL host,
 * so the host never carries a secret and is safe to record.
 */
function readMeteredRequestHostname(
	originalUrl: string,
	transformedUrl: string | null,
) {
	const originalHostname = readRequestHostname(originalUrl)
	if (originalHostname) return originalHostname
	return transformedUrl === null ? '' : readRequestHostname(transformedUrl)
}

function readRequestHostname(url: string) {
	return URL.parse(url)?.hostname ?? ''
}

function cancelUpstreamBody(response: Response) {
	return outbound('mcp.gateway.cancelBody', () => response.body?.cancel(), {
		timeout: 'Infinity',
	}).pipe(Effect.mapError(outboundCause))
}

function readResponseContentLengthBytes(
	response: Response,
): { bytes: number } | Record<string, never> {
	const raw = response.headers.get('content-length')
	if (raw == null) {
		return {}
	}
	const bytes = Number(raw)
	if (!Number.isFinite(bytes) || bytes < 0) {
		return {}
	}
	return { bytes }
}

const redirectStatusCodes = new Set([301, 302, 303, 307, 308])

function isRedirectStatus(status: number) {
	return redirectStatusCodes.has(status)
}

/**
 * Fetch redirect method rewrite: 303 always becomes GET (except HEAD);
 * 301/302 rewrite only POST → GET. PUT/PATCH keep their method (and need a
 * body for 307/308 replay, which this helper does not buffer).
 */
function redirectRewritesToGet(status: number, method: string) {
	if (status === 303) return method !== 'HEAD'
	if ((status === 301 || status === 302) && method === 'POST') return true
	return false
}

const crossOriginFilteredHeaders = [
	'authorization',
	'proxy-authorization',
	'cookie',
] as const

function sameOrigin(a: URL, b: URL) {
	return a.origin === b.origin
}

/**
 * Follow redirects for requests that carried no filled credential, without
 * buffering a streamed upload for 307/308 body replay. Hops that would need
 * that replay, or that would downgrade https→http, are returned as-is.
 */
const followRedirectsWithoutCredentialReplay = Effect.fn(
	'mcp.followRedirectsWithoutCredentialReplay',
)(function* (input: {
	response: Response
	request: Request
	fetch: GatewayFetch
	signal: AbortSignal
}): Effect.fn.Return<Response, unknown> {
	let response = input.response
	let request = input.request
	let followed = false
	for (let hop = 0; hop < 20; hop += 1) {
		if (!isRedirectStatus(response.status)) {
			return followed
				? withLanding(response, {
						url: response.url || request.url,
						redirected: true,
					})
				: response
		}
		const location = response.headers.get('location')
		if (!location) return response
		const rewritesToGet = redirectRewritesToGet(response.status, request.method)
		const needsBodyReplay = !rewritesToGet && request.body !== null
		if (needsBodyReplay) {
			// 307/308 (or 301/302 PUT) with a body would replay bytes already
			// consumed from a stream. Do not buffer the upload.
			return response
		}
		const currentUrl = new URL(response.url || request.url)
		const nextUrl = new URL(location, currentUrl)
		if (currentUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
			// Match browser fail-closed on scheme downgrade for followed hops.
			return response
		}
		yield* cancelUpstreamBody(response).pipe(Effect.ignore)
		const headers = new Headers(request.headers)
		if (rewritesToGet) {
			headers.delete('content-type')
			headers.delete('content-length')
			headers.delete('content-encoding')
			headers.delete('content-language')
			headers.delete('content-location')
		}
		if (!sameOrigin(currentUrl, nextUrl)) {
			for (const name of crossOriginFilteredHeaders) {
				headers.delete(name)
			}
		}
		request = new Request(nextUrl, {
			method: rewritesToGet ? 'GET' : request.method,
			headers,
			signal: input.signal,
			redirect: 'manual',
		})
		response = yield* input.fetch(request)
		followed = true
	}
	return yield* Effect.fail(new TypeError('Too many redirects.'))
})

function isLoginRetryLater(error: unknown) {
	return (
		error instanceof CredentialLoginRetryLaterError ||
		(error instanceof CredentialClientError &&
			error.body.code === 'login_retry_later')
	)
}
