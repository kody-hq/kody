import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	readRequestBodyUpTo,
	RequestBodyClientDisconnectedError,
} from '#worker/read-request-body-up-to.ts'
import {
	AccountDeletionInProgressError,
	assertAccountWritable,
} from '#worker/account/deletion-state.ts'
import {
	accountSuspendedErrorCode,
	accountSuspendedMessage,
	isAccountSuspended,
} from '#worker/account/account-suspension.ts'
import { checkRateLimit } from '#app/rate-limit.ts'
import { findPublicOwnerIdentityByHandle } from '#worker/identity/user-lookup.ts'
import {
	buildCredentialPlacementRefusedWebhookError,
	credentialPlacementRefusedCode,
	readCredentialPlacementRefusalFromInvocationBody,
} from '#worker/credentials/placement-refusal.ts'
import {
	resolveWebhookSecretNeed,
	WebhookSecretNeedUnmappedError,
} from './secret-needs.ts'
import { getWebhookEnablementPresence } from '#worker/enablements/repo.ts'
import { planEnablementRuns } from '#worker/enablements/run-gate.ts'
import { jsonResponse } from '#worker/json-response.ts'
import {
	listPackageWebhooks,
	webhookHmacVerification,
	webhookOidcJwtVerification,
} from '#worker/package-registry/manifest.ts'
import { resolveSavedPackageRef } from '#worker/package-registry/repo.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { describeWebhookNotOn } from './approval.ts'
import {
	handleWebhookSubscriptionChallenge,
	webhookChallengeAllowsGet,
	webhookChallengeAllowsPost,
} from './challenge.ts'
import {
	buildWebhookDeliveryIdempotencyKey,
	buildWebhookTimestampBodyPayload,
	buildWebhookUrlFormSortedPayload,
	isWebhookTimestampWithinTolerance,
	parseWebhookReplayTimestamp,
	matchWebhookIngressUrlSecret,
	providedWebhookHmacValues,
	verifyWebhookHmacSignature,
	verifyStandardWebhookSignature,
} from './crypto.ts'
import {
	type AckWebhookDelivery,
	dispatchWebhookInvocation,
	markAckWebhookDelivery,
	readWebhookInvocationResult,
	recordWebhookDelivery,
	webhookAckQueuedHoldMs,
} from './delivery.ts'
import {
	createWebhookDispatchQueueMessage,
	enqueueWebhookDispatch,
	getWebhookDispatchQueueMessageBytes,
	webhookDispatchQueueMessageMaxBytes,
	withSpilledWebhookDispatchPayload,
} from './dispatch-queue-producer.ts'
import {
	deleteWebhookDispatchPayload,
	storeWebhookDispatchPayload,
} from './dispatch-payload-store.ts'
import { collectSafeWebhookHeaders } from './headers.ts'
import { verifyWebhookOidcJwt } from './oidc-jwt.ts'
import {
	buildWebhookCallerIdempotencyHashParams,
	buildWebhookExportParams,
	readWebhookCallerIdempotencyKey,
	resolveWebhookParamsModeFirstArg,
} from './params.ts'
import { stripUntrustedWebhookSyntheticFields } from './synthetic.ts'
import {
	clearWebhookEndpointPreviousHmacSecret,
	clearWebhookEndpointPreviousUrlSecret,
	listWebhookEndpointsByName,
} from './repo.ts'
import {
	resolveWebhookHmacVerificationSecrets,
	type WebhookHmacVerificationSecret,
} from './signing-secret.ts'
import {
	isWebhookPreviousUrlLive,
	webhookDefaultReplayToleranceSeconds,
	webhookIdempotencyKeyHeader,
	webhookMaxPayloadBytes,
	webhookRateLimitConfigFor,
	webhookSyncInvocationTimeoutMs,
} from './types.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

function decodePathComponent(value: string) {
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
}

/**
 * Pick the minted endpoint under a declared name whose current (or still-live
 * previous) URL secret matches the ingress path. Name alone is not identity
 * when several URLs share that name.
 */
async function resolveWebhookEndpointForIngress(input: {
	db: D1Database
	userId: string
	packageId: string
	webhookName: string
	urlSecret: string
	now?: string
}): Promise<{
	endpoint: Awaited<ReturnType<typeof listWebhookEndpointsByName>>[number]
	secretMatch: 'current' | 'previous'
} | null> {
	const endpoints = await listWebhookEndpointsByName({
		db: input.db,
		userId: input.userId,
		packageId: input.packageId,
		webhookName: input.webhookName,
	})
	const now = input.now ?? new Date().toISOString()
	for (const endpoint of endpoints) {
		const secretMatch = await matchWebhookIngressUrlSecret({
			candidate: input.urlSecret,
			currentHash: endpoint.urlSecretHash,
			previousHash: endpoint.previousUrlSecretHash,
		})
		if (secretMatch === 'current') {
			return { endpoint, secretMatch }
		}
		if (secretMatch === 'previous' && isWebhookPreviousUrlLive(endpoint, now)) {
			return { endpoint, secretMatch }
		}
	}
	return null
}

function parseWebhookIngressPath(pathname: string) {
	const parts = pathname.split('/').filter(Boolean)
	if (
		parts.length !== 5 ||
		!parts[0]?.startsWith('@') ||
		parts[0].length <= 1 ||
		parts[1] !== 'webhooks'
	) {
		return null
	}
	const username = decodePathComponent(parts[0].slice(1))
	const packageKodyId = decodePathComponent(parts[2] ?? '')
	const webhookName = decodePathComponent(parts[3] ?? '')
	const urlSecret = decodePathComponent(parts[4] ?? '')
	if (!username || !packageKodyId || !webhookName || !urlSecret) return null
	return { username, packageKodyId, webhookName, urlSecret }
}

export function isWebhookIngressRequest(pathname: string) {
	return parseWebhookIngressPath(pathname) !== null
}

/** Retire rotate-overlap only after the new URL is accepted for dispatch. */
async function retirePreviousWebhookUrlIfConfirmed(input: {
	env: Env
	endpoint: {
		id: string
		userId: OwnerId
		urlSecretHash: string
		previousUrlSecretHash: string | null
	}
	secretMatch: 'current' | 'previous'
}) {
	if (
		input.secretMatch !== 'current' ||
		!input.endpoint.previousUrlSecretHash
	) {
		return
	}
	try {
		await clearWebhookEndpointPreviousUrlSecret({
			db: input.env.APP_DB,
			userId: input.endpoint.userId,
			endpointId: input.endpoint.id,
			urlSecretHash: input.endpoint.urlSecretHash,
		})
	} catch (error) {
		// Bookkeeping only: never change the delivery outcome after dispatch
		// was accepted. The overlap still expires on its own.
		console.error('webhook-previous-url-retire-failed', {
			endpointId: input.endpoint.id,
			error,
		})
	}
}

/**
 * Retire signing-secret grace only after a delivery that verified under the
 * current declared key is accepted: ack enqueue succeeded, or sync dispatch
 * returned 2xx. Compare-and-swap against the observed previous ciphertext so a
 * concurrent rotation is not wiped.
 */
async function retirePreviousWebhookHmacIfConfirmed(input: {
	env: Env
	endpoint: { id: string; userId: OwnerId }
	matchedSource: WebhookHmacVerificationSecret['source'] | null
	previousHmacSecretEncrypted: string | null
}) {
	if (
		input.matchedSource !== 'declared' ||
		!input.previousHmacSecretEncrypted
	) {
		return
	}
	try {
		await clearWebhookEndpointPreviousHmacSecret({
			db: input.env.APP_DB,
			userId: input.endpoint.userId,
			endpointId: input.endpoint.id,
			previousHmacSecretEncrypted: input.previousHmacSecretEncrypted,
		})
	} catch (error) {
		// Bookkeeping only: never change the delivery outcome after dispatch
		// was accepted (ack already enqueued / sync about to invoke).
		console.error('webhook-previous-hmac-retire-failed', {
			endpointId: input.endpoint.id,
			error,
		})
	}
}

function notFoundResponse() {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'not_found',
				message: 'Not found.',
			},
		},
		{ status: 404 },
	)
}

function formatPayloadLimitLabel(maxBytes: number) {
	const megabytes = maxBytes / (1024 * 1024)
	if (Number.isInteger(megabytes)) return `${megabytes} MB`
	return `${maxBytes} bytes`
}

function tooLargeResponse(maxBytes = webhookMaxPayloadBytes) {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'payload_too_large',
				message: `Webhook payload exceeds the ${formatPayloadLimitLabel(maxBytes)} limit.`,
			},
		},
		{ status: 413 },
	)
}

function ackQueueMessageTooLargeResponse() {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'payload_too_large',
				message:
					'Webhook payload is too large for asynchronous delivery (120 KB serialized limit).',
			},
		},
		{ status: 413 },
	)
}

function rateLimitedResponse(retryAfterSeconds: number) {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'rate_limited',
				message: 'Too many webhook requests for this endpoint.',
			},
		},
		{
			status: 429,
			headers: {
				'Retry-After': String(retryAfterSeconds),
			},
		},
	)
}

function enablementNotOnResponse(input: {
	message: string
	approvalUrl: string | null
}) {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'enablement_not_on',
				message: input.message,
				...(input.approvalUrl
					? { details: { approvalUrl: input.approvalUrl } }
					: {}),
			},
		},
		{ status: 409 },
	)
}

function accountBlockedResponse(input: {
	httpStatus: number
	code: string
	message: string
}) {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: input.code,
				message: input.message,
			},
		},
		{ status: input.httpStatus },
	)
}

function invalidParamsResponse() {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'invalid_params',
				message: 'inputMode "params" requires a JSON object body.',
			},
		},
		{ status: 400 },
	)
}

function unauthorizedSignatureResponse() {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'invalid_signature',
				message: 'Webhook signature verification failed.',
			},
		},
		{ status: 401 },
	)
}

async function rejectUnauthorizedSignature(input: {
	env: Env
	endpoint: Parameters<typeof recordWebhookDelivery>[0]['endpoint']
	kodyId: string
	error: string
	payloadBytes: number
	startedAt: string
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	await recordWebhookDelivery({
		env: input.env,
		endpoint: input.endpoint,
		kodyId: input.kodyId,
		outcome: 'rejected',
		httpStatus: 401,
		error: input.error,
		payloadBytes: input.payloadBytes,
		startedAt: input.startedAt,
		waitUntil: input.waitUntil,
	})
	return unauthorizedSignatureResponse()
}

function dispatchUnavailableResponse() {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'webhook_dispatch_unavailable',
				message: 'Webhook dispatch is temporarily unavailable. Please retry.',
			},
		},
		{ status: 503 },
	)
}

function waitUntilFrom(ctx?: ExecutionContext) {
	return ctx ? (promise: Promise<unknown>) => ctx.waitUntil(promise) : undefined
}

async function readBodyWithCap(
	request: Request,
	maxBytes: number,
): Promise<
	| { ok: true; bytes: Uint8Array }
	| { ok: false; response: Response; payloadBytes: number }
> {
	const read = await readRequestBodyUpTo(request, maxBytes)
	if (!read.ok) {
		return {
			ok: false,
			response: tooLargeResponse(),
			payloadBytes: read.byteLength,
		}
	}
	return { ok: true, bytes: read.bytes }
}

function methodNotAllowedResponse(allow: string) {
	return jsonResponse(
		{
			ok: false,
			error: {
				code: 'method_not_allowed',
				message: 'Method not allowed.',
			},
		},
		{ status: 405, headers: { Allow: allow } },
	)
}

export async function handleWebhookIngressRequest(
	request: Request,
	env: Env,
	ctx?: ExecutionContext,
) {
	const pathname = new URL(request.url).pathname
	const route = parseWebhookIngressPath(pathname)
	if (!route) return notFoundResponse()
	if (request.method !== 'POST' && request.method !== 'GET') {
		return methodNotAllowedResponse('GET, POST')
	}

	const receivedAt = new Date().toISOString()
	const waitUntil = waitUntilFrom(ctx)
	const routeOwner = await findPublicOwnerIdentityByHandle({
		db: env.APP_DB,
		handle: route.username,
	})
	if (!routeOwner) return notFoundResponse()

	const savedPackage = await resolveSavedPackageRef(env.APP_DB, {
		userId: routeOwner.ownerId,
		ref: route.packageKodyId,
		match: 'slug',
		followRedirects: true,
	})
	if (!savedPackage) return notFoundResponse()
	// A package moved to another org keeps serving its old URL in place.
	const packageOwnerId = savedPackage.userId

	// Several URLs may share a declared name; match the path secret to the
	// endpoint that owns it (current or still-live previous), not the oldest.
	const matched = await resolveWebhookEndpointForIngress({
		db: env.APP_DB,
		userId: packageOwnerId,
		packageId: savedPackage.id,
		webhookName: route.webhookName,
		urlSecret: route.urlSecret,
		now: receivedAt,
	})
	// Unminted, turned off, wrong secret, or unknown name → indistinguishable 404.
	if (!matched) {
		return notFoundResponse()
	}
	const baseUrl = getAppBaseUrl({ env, requestUrl: request.url })
	// Loads while the enablement check runs. A failure is held, not reported,
	// until the webhook is known to be on. `waitUntil` lets the load settle after
	// an early 404: other requests for this package wait on it while in flight.
	const declarationLoad = (async () => {
		try {
			const loaded = await loadPackageManifestBySourceId({
				env,
				baseUrl,
				userId: packageOwnerId,
				sourceId: savedPackage.sourceId,
			})
			return {
				ok: true as const,
				declared: listPackageWebhooks(loaded.manifest).find(
					(webhook) => webhook.name === route.webhookName,
				),
			}
		} catch (error) {
			return { ok: false as const, error }
		}
	})()
	waitUntil?.(declarationLoad)
	const enablementPresence = await getWebhookEnablementPresence({
		db: env.APP_DB,
		orgId: packageOwnerId,
		endpointId: matched.endpoint.id,
	})
	if (enablementPresence === 'off') {
		return notFoundResponse()
	}
	const liveEndpoint = matched.endpoint
	const secretMatch = matched.secretMatch

	const declaration = await declarationLoad
	if (!declaration.ok) {
		reportHandledError('load-webhook-declared-manifest', declaration.error)
	}
	const declared = declaration.ok ? declaration.declared : undefined

	const rateLimit = await checkRateLimit(
		env.APP_DB,
		`webhook:user:${liveEndpoint.userId}:endpoint:${liveEndpoint.id}`,
		webhookRateLimitConfigFor(declared?.rateLimitPerMinute),
	)
	if (!rateLimit.allowed) {
		return rateLimitedResponse(rateLimit.retryAfterSeconds ?? 60)
	}

	// Republished package removed/renamed the webhook → deactivate ingress.
	// Rate-limit first so a minted-but-undeclared URL cannot flush delivery
	// history without bound.
	if (!declared) {
		await recordWebhookDelivery({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			outcome: 'rejected',
			httpStatus: 404,
			error: 'webhook_not_declared',
			payloadBytes: 0,
			startedAt: receivedAt,
			waitUntil,
		})
		return notFoundResponse()
	}

	const resolveChallengeSecret = async (secretName: string) => {
		const { value } = await resolveWebhookSecretNeed({
			env,
			endpoint: liveEndpoint,
			key: secretName.trim(),
		})
		return value
	}

	/**
	 * Reads both account states at once. Deletion is settled first, so it wins
	 * over suspension and a failed suspension read cannot hide it.
	 */
	async function findAccountBlock() {
		const suspension = isAccountSuspended({
			db: env.APP_DB,
			stableUserId: liveEndpoint.userId,
		})
		// Marks the rejection handled if the check below throws or returns
		// first; the await at the end still surfaces it.
		suspension.catch(() => {})
		try {
			await assertAccountWritable(env, liveEndpoint.userId)
		} catch (error) {
			if (!(error instanceof AccountDeletionInProgressError)) throw error
			return {
				httpStatus: 409,
				code: 'account_deleting',
				message: error.message,
			}
		}
		if (!(await suspension)) return null
		return {
			httpStatus: 403,
			code: accountSuspendedErrorCode,
			message: accountSuspendedMessage,
		}
	}

	// Subscription challenges are answered by the platform only — never invoke
	// package code, never record delivery history, never mutate kody state.
	// Account-state rejects for challenge probes also skip delivery history.
	if (declared.challenge && request.method === 'GET') {
		const accountBlock = await findAccountBlock()
		if (accountBlock) return accountBlockedResponse(accountBlock)
		const challengeResult = await handleWebhookSubscriptionChallenge({
			request,
			challenge: declared.challenge,
			resolveSecret: resolveChallengeSecret,
		})
		if (challengeResult.kind === 'respond') {
			return challengeResult.response
		}
	}

	if (request.method !== 'POST') {
		return methodNotAllowedResponse(
			webhookChallengeAllowsGet(declared.challenge) ? 'GET, POST' : 'POST',
		)
	}

	let bodyResult: Awaited<ReturnType<typeof readBodyWithCap>>
	try {
		bodyResult = await readBodyWithCap(request, webhookMaxPayloadBytes)
	} catch (error) {
		if (!(error instanceof RequestBodyClientDisconnectedError)) throw error
		return jsonResponse(
			{ ok: false, error: { code: error.code, message: error.message } },
			{ status: error.status },
		)
	}
	if (!bodyResult.ok) {
		await recordWebhookDelivery({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			outcome: 'rejected',
			httpStatus: 413,
			error: 'payload_too_large',
			payloadBytes: bodyResult.payloadBytes,
			startedAt: receivedAt,
			waitUntil,
		})
		return bodyResult.response
	}
	const bodyBytes = bodyResult.bytes
	const bodyBuffer = bodyBytes.buffer.slice(
		bodyBytes.byteOffset,
		bodyBytes.byteOffset + bodyBytes.byteLength,
	) as ArrayBuffer
	const bodyText = new TextDecoder().decode(bodyBytes)

	if (declared.challenge && webhookChallengeAllowsPost(declared.challenge)) {
		const challengeResult = await handleWebhookSubscriptionChallenge({
			request,
			challenge: declared.challenge,
			resolveSecret: resolveChallengeSecret,
			bodyText,
		})
		if (challengeResult.kind === 'respond') {
			const accountBlock = await findAccountBlock()
			if (accountBlock) return accountBlockedResponse(accountBlock)
			return challengeResult.response
		}
	}

	const accountBlock = await findAccountBlock()
	if (accountBlock) {
		await recordWebhookDelivery({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			outcome: 'rejected',
			httpStatus: accountBlock.httpStatus,
			error: accountBlock.code,
			payloadBytes: bodyBytes.byteLength,
			startedAt: receivedAt,
			waitUntil,
		})
		return accountBlockedResponse(accountBlock)
	}

	const rejectUnauthorized = (error: string) =>
		rejectUnauthorizedSignature({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			error,
			payloadBytes: bodyBytes.byteLength,
			startedAt: receivedAt,
			waitUntil,
		})

	const verification = webhookHmacVerification(declared.verification)
	if (
		verification?.signedPayload === 'url.form-sorted' &&
		request.headers
			.get('content-type')
			?.split(';', 1)[0]
			?.trim()
			.toLowerCase() !== 'application/x-www-form-urlencoded'
	) {
		return rejectUnauthorized('unsupported_content_type')
	}

	let replayTimestampToken: string | undefined
	if (declared.replay?.timestampHeader) {
		const timestampFormat = declared.replay.timestampFormat
		if (!timestampFormat) {
			return rejectUnauthorized('invalid_timestamp')
		}
		const parsedTimestamp = parseWebhookReplayTimestamp({
			headerValue: request.headers.get(declared.replay.timestampHeader),
			format: timestampFormat,
		})
		if (!parsedTimestamp.ok) {
			return rejectUnauthorized(
				parsedTimestamp.reason === 'missing'
					? 'missing_timestamp'
					: 'invalid_timestamp',
			)
		}
		const toleranceSeconds =
			declared.replay.toleranceSeconds ?? webhookDefaultReplayToleranceSeconds
		if (
			!isWebhookTimestampWithinTolerance({
				timestampMs: parsedTimestamp.timestampMs,
				nowMs: Date.parse(receivedAt),
				toleranceSeconds,
			})
		) {
			return rejectUnauthorized('timestamp_outside_tolerance')
		}
		replayTimestampToken = parsedTimestamp.timestampToken
	}

	const replayDeliveryId = declared.replay?.deliveryIdHeader
		? request.headers.get(declared.replay.deliveryIdHeader)?.trim()
		: undefined
	if (declared.replay?.deliveryIdHeader && !replayDeliveryId) {
		return rejectUnauthorized('missing_delivery_id')
	}

	// A declared `oidc-jwt` scheme never falls back to URL-secret-only auth.
	// The bearer token is read here and stays out of the export headers.
	const oidcVerification = webhookOidcJwtVerification(declared.verification)
	if (oidcVerification) {
		const oidcResult = await verifyWebhookOidcJwt({
			authorization: request.headers.get('authorization'),
			verification: oidcVerification,
			nowMs: Date.parse(receivedAt),
		})
		if (!oidcResult.ok) {
			return rejectUnauthorized(oidcResult.error)
		}
	}

	// A declared HMAC scheme never falls back to URL-secret-only auth.
	// Webhooks that declare no verification are permanently supported as
	// `{ type: 'url-secret' }`: senders like Microsoft Graph cannot sign.
	// Permanent: the log counts requests that rely on the implicit default,
	// even ones a later check rejects.
	let matchedHmacSource: WebhookHmacVerificationSecret['source'] | null = null
	let observedPreviousHmacCiphertext: string | null = null
	if (!verification) {
		if (!declared.verification) {
			console.info('webhook-url-secret-only-authenticated', {
				endpointId: liveEndpoint.id,
				ownerId: liveEndpoint.userId,
				packageId: liveEndpoint.packageId,
				webhookName: liveEndpoint.webhookName,
			})
		}
	} else {
		const headerName = verification.header
		const provided = request.headers.get(headerName)
		if (!provided) {
			return rejectUnauthorized('missing_signature')
		}
		let hmacSecrets: Array<WebhookHmacVerificationSecret>
		let previousHmacSecretEncrypted: string | null = null
		try {
			const resolved = await resolveWebhookHmacVerificationSecrets({
				env,
				userId: liveEndpoint.userId,
				endpoint: liveEndpoint,
				verification,
			})
			hmacSecrets = resolved.secrets
			previousHmacSecretEncrypted = resolved.previousHmacSecretEncrypted
		} catch (error) {
			if (error instanceof WebhookSecretNeedUnmappedError) {
				return rejectUnauthorized(error.message)
			}
			reportHandledError('resolve-webhook-verification-secrets', error)
			return rejectUnauthorized(
				verification.secretName
					? `verification_secret_missing:${verification.secretName}`
					: 'verification_secret_missing:package_owned_hmac',
			)
		}
		const signedPayload = verification.signedPayload ?? 'body'
		let hmacPayload = bodyBuffer
		if (signedPayload === 'timestamp.body') {
			if (!replayTimestampToken) {
				return rejectUnauthorized('invalid_timestamp')
			}
			hmacPayload = buildWebhookTimestampBodyPayload({
				timestampToken: replayTimestampToken,
				body: bodyBuffer,
			})
		} else if (signedPayload === 'url.form-sorted') {
			hmacPayload = buildWebhookUrlFormSortedPayload({
				url: request.url,
				body: bodyBytes,
				formFields: verification.formFields,
			})
		}
		const providedValues = providedWebhookHmacValues({
			provided,
			verificationHeader: headerName,
			timestampHeader: declared.replay?.timestampHeader,
			timestampFormat: declared.replay?.timestampFormat,
		})
		let matched: WebhookHmacVerificationSecret | null = null
		for (const secret of hmacSecrets) {
			if (verification.profile === 'standard-webhooks') {
				if (
					replayDeliveryId &&
					replayTimestampToken &&
					(await verifyStandardWebhookSignature({
						secret: secret.value,
						deliveryId: replayDeliveryId,
						timestampToken: replayTimestampToken,
						body: bodyBuffer,
						provided,
					}))
				) {
					matched = secret
					break
				}
				continue
			}
			for (const candidate of providedValues) {
				if (
					await verifyWebhookHmacSignature({
						algorithm: verification.type,
						secret: secret.value,
						body: hmacPayload,
						encoding: verification.encoding,
						prefix: verification.prefix,
						provided: candidate,
					})
				) {
					matched = secret
					break
				}
			}
			if (matched) break
		}
		if (!matched) {
			return rejectUnauthorized('invalid_signature')
		}
		if (matched.source === 'stored' && hmacSecrets[0]?.source === 'declared') {
			console.warn('webhook-signature-matched-stored-secret-not-declared', {
				endpointId: liveEndpoint.id,
				secretName: verification.secretName,
			})
		}
		matchedHmacSource = matched.source
		observedPreviousHmacCiphertext = previousHmacSecretEncrypted
	}

	const extraAllowedHeaders = [
		...(verification ? [verification.header] : []),
		...(declared.replay?.timestampHeader
			? [declared.replay.timestampHeader]
			: []),
		...(declared.replay?.deliveryIdHeader
			? [declared.replay.deliveryIdHeader]
			: []),
		webhookIdempotencyKeyHeader,
	].filter(
		// The verified bearer token never reaches package code, even when a
		// replay header names `Authorization`.
		(header) =>
			!oidcVerification || header.trim().toLowerCase() !== 'authorization',
	)
	const safeHeaders = collectSafeWebhookHeaders(request, extraAllowedHeaders)
	const requestParams = buildWebhookExportParams({
		packageKodyId: savedPackage.kodyId,
		webhookName: route.webhookName,
		request,
		bodyText,
		receivedAt,
		headers: safeHeaders,
	})
	const paramsMode =
		declared.inputMode === 'params'
			? resolveWebhookParamsModeFirstArg(requestParams.request.json)
			: null
	if (paramsMode && !paramsMode.ok) {
		await recordWebhookDelivery({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			outcome: 'rejected',
			httpStatus: 400,
			error: 'invalid_params',
			payloadBytes: bodyBytes.byteLength,
			startedAt: receivedAt,
			waitUntil,
		})
		return invalidParamsResponse()
	}
	const exportParams = paramsMode?.ok
		? stripUntrustedWebhookSyntheticFields(paramsMode.params)
		: requestParams
	const deliveryId = crypto.randomUUID()
	const callerIdempotencyKey =
		verification?.profile === 'standard-webhooks'
			? undefined
			: readWebhookCallerIdempotencyKey({
					request,
					json: requestParams.request.json,
					allowBodyKey: declared.inputMode === 'params',
				})
	const providerDeliveryId = callerIdempotencyKey ? undefined : replayDeliveryId
	const idempotencyKey = callerIdempotencyKey
		? callerIdempotencyKey
		: providerDeliveryId
			? await buildWebhookDeliveryIdempotencyKey({
					userId: liveEndpoint.userId,
					packageId: liveEndpoint.packageId,
					webhookName: liveEndpoint.webhookName,
					deliveryId: providerDeliveryId,
				})
			: `webhook:${liveEndpoint.id}:${deliveryId}`
	// Delivery-id keys identify the event, not the HTTP attempt. Provider
	// retries change `receivedAt` and often headers; the same delivery id is
	// still that event even when body bytes differ. Matching the ledger by
	// key alone (`idempotencyParamsHash: 'ignore'`) returns the original
	// acknowledgement instead of hashing those volatile fields. A different
	// delivery id cannot reuse another event's ack because the key already
	// binds userId + packageId + webhookName + deliveryId.
	//
	// Caller Idempotency-Key (and params-mode JSON idempotencyKey) use the
	// standard include-hash ledger: same key + same payload replays; a
	// different payload is 409. Request-mode caller keys hash the JSON body
	// (not the envelope) so receivedAt does not break retries.
	const idempotencyParamsHash = providerDeliveryId
		? ('ignore' as const)
		: undefined
	const idempotencyHashParams =
		callerIdempotencyKey && declared.inputMode !== 'params'
			? buildWebhookCallerIdempotencyHashParams({
					json: requestParams.request.json,
					bodyText,
				})
			: undefined

	if (declared.responseMode === 'ack') {
		// Ack mode answers before the queue consumer runs, so the sender learns
		// here that nothing will run. The consumer checks again.
		const plan = await planEnablementRuns({
			env,
			orgId: liveEndpoint.userId,
			packageId: liveEndpoint.packageId,
			trigger: { kind: 'webhook', instanceId: liveEndpoint.id },
		})
		if (plan.runs.length === 0) {
			await recordWebhookDelivery({
				env,
				endpoint: liveEndpoint,
				kodyId: savedPackage.kodyId,
				outcome: 'rejected',
				httpStatus: 409,
				error: 'enablement_not_on',
				payloadBytes: bodyBytes.byteLength,
				startedAt: receivedAt,
				waitUntil,
			})
			return enablementNotOnResponse(
				await describeWebhookNotOn({
					env,
					baseUrl,
					endpoint: liveEndpoint,
					packageKodyId: savedPackage.kodyId,
					plan,
				}),
			)
		}
		let message = createWebhookDispatchQueueMessage({
			endpoint: {
				id: liveEndpoint.id,
				userId: liveEndpoint.userId,
				packageId: liveEndpoint.packageId,
				webhookName: liveEndpoint.webhookName,
			},
			packageKodyId: savedPackage.kodyId,
			exportName: declared.exportName,
			params: requestParams,
			...(declared.inputMode === 'params'
				? { inputMode: 'params' as const }
				: {}),
			idempotencyKey,
			...(idempotencyParamsHash ? { idempotencyParamsHash } : {}),
			...(callerIdempotencyKey ? { callerIdempotency: true as const } : {}),
			deliveryId,
			payloadBytes: bodyBytes.byteLength,
			receivedAt,
		})
		if (
			getWebhookDispatchQueueMessageBytes(message) >
			webhookDispatchQueueMessageMaxBytes
		) {
			try {
				const payloadKvKey = await storeWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					userId: liveEndpoint.userId,
					deliveryId,
					body: bodyText,
				})
				message = withSpilledWebhookDispatchPayload(message, payloadKvKey)
			} catch (error) {
				console.error('webhook-dispatch-payload-store-failed', {
					endpointId: liveEndpoint.id,
					error,
				})
				return dispatchUnavailableResponse()
			}
		}
		if (
			getWebhookDispatchQueueMessageBytes(message) >
			webhookDispatchQueueMessageMaxBytes
		) {
			if (message.payloadKvKey) {
				await deleteWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					key: message.payloadKvKey,
				}).catch((error) => {
					console.error('webhook-dispatch-payload-delete-failed', {
						endpointId: liveEndpoint.id,
						error,
					})
				})
			}
			await recordWebhookDelivery({
				env,
				endpoint: liveEndpoint,
				kodyId: savedPackage.kodyId,
				outcome: 'rejected',
				httpStatus: 413,
				error: 'payload_too_large_for_ack_queue',
				payloadBytes: bodyBytes.byteLength,
				invocationId: deliveryId,
				startedAt: receivedAt,
				waitUntil,
			})
			return ackQueueMessageTooLargeResponse()
		}
		const ackDelivery: AckWebhookDelivery = {
			endpoint: message.endpoint,
			kodyId: savedPackage.kodyId,
			deliveryId,
			payloadBytes: bodyBytes.byteLength,
			receivedAt,
		}
		// The row exists before the 202 so an accepted delivery is never
		// invisible, even when its consumer is killed before it records.
		const accepted = await markAckWebhookDelivery({
			env,
			delivery: ackDelivery,
			state: 'accepted',
			holdMs: webhookAckQueuedHoldMs,
			enablement: plan.runs[0],
		})
		if (!accepted) {
			if (message.payloadKvKey) {
				await deleteWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					key: message.payloadKvKey,
				}).catch((error) => {
					console.error('webhook-dispatch-payload-delete-failed', {
						endpointId: liveEndpoint.id,
						error,
					})
				})
			}
			console.error('webhook-dispatch-accept-record-failed', {
				endpointId: liveEndpoint.id,
				deliveryId,
			})
			return dispatchUnavailableResponse()
		}
		try {
			await enqueueWebhookDispatch({
				queue: env.WEBHOOK_DISPATCH_QUEUE,
				message,
			})
		} catch (error) {
			await recordWebhookDelivery({
				env,
				endpoint: liveEndpoint,
				kodyId: savedPackage.kodyId,
				outcome: 'failed',
				httpStatus: 503,
				error: 'dispatch_unavailable',
				payloadBytes: bodyBytes.byteLength,
				invocationId: deliveryId,
				startedAt: receivedAt,
				waitUntil,
			})
			if (message.payloadKvKey) {
				await deleteWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					key: message.payloadKvKey,
				}).catch((error) => {
					console.error('webhook-dispatch-payload-delete-failed', {
						endpointId: liveEndpoint.id,
						error,
					})
				})
			}
			console.error('webhook-dispatch-enqueue-failed', {
				endpointId: liveEndpoint.id,
				error,
			})
			return dispatchUnavailableResponse()
		}
		await retirePreviousWebhookUrlIfConfirmed({
			env,
			endpoint: liveEndpoint,
			secretMatch,
		})
		await retirePreviousWebhookHmacIfConfirmed({
			env,
			endpoint: liveEndpoint,
			matchedSource: matchedHmacSource,
			previousHmacSecretEncrypted: observedPreviousHmacCiphertext,
		})
		return jsonResponse({ ok: true }, { status: 202 })
	}

	try {
		const response = await withDeadline(
			{
				label: 'webhook.sync_invocation',
				timeoutMs: webhookSyncInvocationTimeoutMs,
				drainMs: outboundTimeoutMs.durableObject,
			},
			(signal) =>
				dispatchWebhookInvocation({
					env,
					baseUrl,
					endpoint: liveEndpoint,
					packageKodyId: savedPackage.kodyId,
					exportName: declared.exportName,
					params: exportParams,
					idempotencyKey,
					claimOwner: deliveryId,
					...(idempotencyParamsHash ? { idempotencyParamsHash } : {}),
					...(idempotencyHashParams ? { idempotencyHashParams } : {}),
					signal,
				}),
		)
		if (response.status === 409) {
			await recordWebhookDelivery({
				env,
				endpoint: liveEndpoint,
				kodyId: savedPackage.kodyId,
				outcome: 'rejected',
				httpStatus: 409,
				error: `invocation_status_409`,
				payloadBytes: bodyBytes.byteLength,
				invocationId: deliveryId,
				result: readWebhookInvocationResult(response.body),
				invocationBody: response.body,
				startedAt: receivedAt,
				waitUntil,
				request: response.request,
				executionContext: response.executionContext,
			})
			return jsonResponse(response.body, { status: 409 })
		}
		const ok = response.status >= 200 && response.status < 300
		const placementRefusal = ok
			? null
			: readCredentialPlacementRefusalFromInvocationBody(response.body)
		const deliveryRun = await recordWebhookDelivery({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			outcome: ok ? 'delivered' : 'failed',
			httpStatus: ok ? response.status : 502,
			error: ok
				? null
				: placementRefusal
					? credentialPlacementRefusedCode
					: `invocation_status_${response.status}`,
			payloadBytes: bodyBytes.byteLength,
			invocationId: deliveryId,
			result: readWebhookInvocationResult(response.body),
			invocationBody: response.body,
			startedAt: receivedAt,
			waitUntil,
			request: response.request,
			executionContext: response.executionContext,
		})
		if (!ok) {
			return jsonResponse(
				{
					ok: false,
					error: placementRefusal
						? buildCredentialPlacementRefusedWebhookError(placementRefusal)
						: invocationFailedWebhookError,
					...webhookRunReference(deliveryRun),
				},
				{ status: 502 },
			)
		}
		// Sync: retire only after a successful invocation. A 409/502/timeout
		// must leave previous_* so senders still on the old URL or key keep
		// working for the rest of the grace window.
		await retirePreviousWebhookUrlIfConfirmed({
			env,
			endpoint: liveEndpoint,
			secretMatch,
		})
		await retirePreviousWebhookHmacIfConfirmed({
			env,
			endpoint: liveEndpoint,
			matchedSource: matchedHmacSource,
			previousHmacSecretEncrypted: observedPreviousHmacCiphertext,
		})
		return jsonResponse(response.body, { status: response.status })
	} catch (error) {
		reportHandledError('invoke-webhook-export', error)
		const deliveryRun = await recordWebhookDelivery({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			outcome: 'failed',
			httpStatus: 502,
			error: error instanceof Error ? error.message : 'invocation_failed',
			payloadBytes: bodyBytes.byteLength,
			invocationId: deliveryId,
			startedAt: receivedAt,
			waitUntil,
		})
		return jsonResponse(
			{
				ok: false,
				error: invocationFailedWebhookError,
				...webhookRunReference(deliveryRun),
			},
			{ status: 502 },
		)
	}
}

const invocationFailedWebhookError = {
	code: 'invocation_failed',
	message:
		'Bound package export invocation failed. The package owner can open this run in Activity to see why.',
}

/**
 * The delivery run's id, so a caller can hand the owner a reference to the
 * Activity run that holds the full error. Omitted when the run was not
 * recorded.
 */
function webhookRunReference(run: { id: string } | null) {
	return run ? { runId: run.id } : {}
}
