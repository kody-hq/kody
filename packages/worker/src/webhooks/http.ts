import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { readRequestBodyUpTo } from '#worker/read-request-body-up-to.ts'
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
import { attestedPackageStamp } from '#worker/credentials/package-stamp.ts'
import {
	buildCredentialPlacementRefusedWebhookError,
	credentialPlacementRefusedCode,
	readCredentialPlacementRefusalFromInvocationBody,
} from '#worker/credentials/placement-refusal.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { PackageSecretAccessDeniedError } from '#mcp/secrets/package-access.ts'
import { getWebhookEnablementPresence } from '#worker/enablements/repo.ts'
import { planEnablementRuns } from '#worker/enablements/run-gate.ts'
import { jsonResponse } from '#worker/json-response.ts'
import {
	listPackageWebhooks,
	webhookHmacVerification,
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
	type WebhookEndpointRecord,
	webhookDefaultReplayToleranceSeconds,
	webhookIdempotencyKeyHeader,
	webhookMaxPayloadBytes,
	webhookRateLimitConfigFor,
	webhookSyncInvocationTimeoutMs,
} from './types.ts'

function decodePathComponent(value: string) {
	if (/%(?![0-9A-Fa-f]{2})/.test(value)) return value
	return decodeURIComponent(value)
}

/**
 * Pick the minted endpoint under a declared name whose current (or still-live
 * previous) URL secret matches the ingress path. Name alone is not identity
 * when several URLs share that name.
 */
export const resolveWebhookEndpointForIngress = Effect.fn(
	'webhooks.http.resolveWebhookEndpointForIngress',
)(function* (input: {
	db: D1Database
	userId: string
	packageId: string
	webhookName: string
	urlSecret: string
	now?: string
}): Effect.fn.Return<
	{
		endpoint: WebhookEndpointRecord
		secretMatch: 'current' | 'previous'
	} | null,
	unknown
> {
	const endpoints = yield* listWebhookEndpointsByName({
		db: input.db,
		userId: input.userId,
		packageId: input.packageId,
		webhookName: input.webhookName,
	})
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	for (const endpoint of endpoints) {
		const secretMatch = yield* matchWebhookIngressUrlSecret({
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
})

export function parseWebhookIngressPath(pathname: string) {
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
const retirePreviousWebhookUrlIfConfirmed = Effect.fn(
	'webhooks.http.retirePreviousWebhookUrlIfConfirmed',
)(function* (input: {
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
	yield* clearWebhookEndpointPreviousUrlSecret({
		db: input.env.APP_DB,
		userId: input.endpoint.userId,
		endpointId: input.endpoint.id,
		urlSecretHash: input.endpoint.urlSecretHash,
	})
})

/**
 * Retire signing-secret grace only after a delivery that verified under the
 * current declared key is accepted: ack enqueue succeeded, or sync dispatch
 * returned 2xx. Compare-and-swap against the observed previous ciphertext so a
 * concurrent rotation is not wiped.
 */
const retirePreviousWebhookHmacIfConfirmed = Effect.fn(
	'webhooks.http.retirePreviousWebhookHmacIfConfirmed',
)(function* (input: {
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
	yield* clearWebhookEndpointPreviousHmacSecret({
		db: input.env.APP_DB,
		userId: input.endpoint.userId,
		endpointId: input.endpoint.id,
		previousHmacSecretEncrypted: input.previousHmacSecretEncrypted,
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				// Bookkeeping only: never change the delivery outcome after dispatch
				// was accepted (ack already enqueued / sync about to invoke).
				console.error('webhook-previous-hmac-retire-failed', {
					endpointId: input.endpoint.id,
					error,
				})
			}),
		),
	)
})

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

const rejectUnauthorizedSignature = Effect.fn(
	'webhooks.http.rejectUnauthorizedSignature',
)(function* (input: {
	env: Env
	endpoint: Parameters<typeof recordWebhookDelivery>[0]['endpoint']
	kodyId: string
	error: string
	payloadBytes: number
	startedAt: string
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	yield* recordWebhookDelivery({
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
})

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

const readBodyWithCap = Effect.fn('webhooks.http.readBodyWithCap')(function* (
	request: Request,
	maxBytes: number,
): Effect.fn.Return<
	| { ok: true; bytes: Uint8Array }
	| { ok: false; response: Response; payloadBytes: number },
	unknown
> {
	const read = yield* legacy('worker.readRequestBodyUpTo', () =>
		readRequestBodyUpTo(request, maxBytes),
	)
	if (!read.ok) {
		return {
			ok: false,
			response: tooLargeResponse(),
			payloadBytes: read.byteLength,
		}
	}
	return { ok: true, bytes: read.bytes }
})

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

const resolveWebhookChallengeSecret = Effect.fn(
	'webhooks.http.resolveWebhookChallengeSecret',
)(function* (input: {
	env: Env
	userId: OwnerId
	packageId: string
	baseUrl: string
	secretName: string
}) {
	const resolved = yield* legacy('credentials.resolveCredential', () =>
		resolveCredential({
			env: input.env,
			orgId: input.userId,
			actor: null,
			packageStamp: attestedPackageStamp(input.packageId),
			baseUrl: input.baseUrl,
			credential: { use: 'webhook-secret', name: input.secretName },
		}),
	).pipe(
		Effect.catch((error: unknown) => {
			if (error instanceof PackageSecretAccessDeniedError) {
				return Effect.succeed(null)
			}
			return Effect.fail(error)
		}),
	)
	if (!resolved?.found || !resolved.value) return null
	return resolved.value
})

export const handleWebhookIngressRequest = Effect.fn(
	'webhooks.http.handleWebhookIngressRequest',
)(function* (
	request: Request,
	env: Env,
	ctx?: ExecutionContext,
): Effect.fn.Return<Response, unknown> {
	const pathname = new URL(request.url).pathname
	const route = parseWebhookIngressPath(pathname)
	if (!route) return notFoundResponse()
	if (request.method !== 'POST' && request.method !== 'GET') {
		return methodNotAllowedResponse('GET, POST')
	}

	const receivedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	const waitUntil = waitUntilFrom(ctx)
	const routeOwner = yield* legacy(
		'identity.findPublicOwnerIdentityByHandle',
		() =>
			findPublicOwnerIdentityByHandle({
				db: env.APP_DB,
				handle: route.username,
			}),
	)
	if (!routeOwner) return notFoundResponse()

	const savedPackage = yield* legacy(
		'package-registry.resolveSavedPackageRef',
		() =>
			resolveSavedPackageRef(env.APP_DB, {
				userId: routeOwner.ownerId,
				ref: route.packageKodyId,
				match: 'slug',
				followRedirects: true,
			}),
	)
	if (!savedPackage) return notFoundResponse()

	// Several URLs may share a declared name; match the path secret to the
	// endpoint that owns it (current or still-live previous), not the oldest.
	const matched = yield* resolveWebhookEndpointForIngress({
		db: env.APP_DB,
		userId: routeOwner.ownerId,
		packageId: savedPackage.id,
		webhookName: route.webhookName,
		urlSecret: route.urlSecret,
		now: receivedAt,
	})
	// Unminted, turned off, wrong secret, or unknown name → indistinguishable 404.
	if (!matched) {
		return notFoundResponse()
	}
	const enablementPresence = yield* legacy(
		'enablements.getWebhookEnablementPresence',
		() =>
			getWebhookEnablementPresence({
				db: env.APP_DB,
				orgId: routeOwner.ownerId,
				endpointId: matched.endpoint.id,
			}),
	)
	if (enablementPresence === 'off') {
		return notFoundResponse()
	}
	const liveEndpoint = matched.endpoint
	const secretMatch = matched.secretMatch

	const baseUrl = getAppBaseUrl({ env, requestUrl: request.url })
	const declared = yield* legacy(
		'package-registry.loadPackageManifestBySourceId',
		() =>
			loadPackageManifestBySourceId({
				env,
				baseUrl,
				userId: routeOwner.ownerId,
				sourceId: savedPackage.sourceId,
			}),
	).pipe(
		Effect.map((loaded) =>
			listPackageWebhooks(loaded.manifest).find(
				(webhook) => webhook.name === route.webhookName,
			),
		),
		Effect.catch(() => Effect.succeed(undefined)),
	)

	const rateLimit = yield* legacy('app.checkRateLimit', () =>
		checkRateLimit(
			env.APP_DB,
			`webhook:user:${liveEndpoint.userId}:endpoint:${liveEndpoint.id}`,
			webhookRateLimitConfigFor(declared?.rateLimitPerMinute),
		),
	)
	if (!rateLimit.allowed) {
		return rateLimitedResponse(rateLimit.retryAfterSeconds ?? 60)
	}

	// Republished package removed/renamed the webhook → deactivate ingress.
	// Rate-limit first so a minted-but-undeclared URL cannot flush delivery
	// history without bound.
	if (!declared) {
		yield* recordWebhookDelivery({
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

	const resolveChallengeSecret = (secretName: string) =>
		resolveWebhookChallengeSecret({
			env,
			userId: liveEndpoint.userId,
			packageId: liveEndpoint.packageId,
			baseUrl,
			secretName,
		})

	function rejectAccountStateWithoutDelivery(input: {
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

	const assertOwnerAllowsChallenge = Effect.fn(
		'webhooks.http.assertOwnerAllowsChallenge',
	)(function* (): Effect.fn.Return<Response | null, unknown> {
		const deletionBlock = yield* legacy('account.assertAccountWritable', () =>
			assertAccountWritable(env, liveEndpoint.userId),
		).pipe(
			Effect.as(null as Response | null),
			Effect.catch((error) => {
				if (!(error instanceof AccountDeletionInProgressError)) {
					return Effect.fail(error)
				}
				return Effect.succeed(
					rejectAccountStateWithoutDelivery({
						httpStatus: 409,
						code: 'account_deleting',
						message: error.message,
					}),
				)
			}),
		)
		if (deletionBlock) return deletionBlock
		const suspended = yield* legacy('account.isAccountSuspended', () =>
			isAccountSuspended({
				db: env.APP_DB,
				stableUserId: liveEndpoint.userId,
			}),
		)
		if (suspended) {
			return rejectAccountStateWithoutDelivery({
				httpStatus: 403,
				code: accountSuspendedErrorCode,
				message: accountSuspendedMessage,
			})
		}
		return null
	})

	// Subscription challenges are answered by the platform only — never invoke
	// package code, never record delivery history, never mutate kody state.
	// Account-state rejects for challenge probes also skip delivery history.
	if (declared.challenge && request.method === 'GET') {
		const accountBlock = yield* assertOwnerAllowsChallenge()
		if (accountBlock) return accountBlock
		const challengeResult = yield* handleWebhookSubscriptionChallenge({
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

	const bodyResult = yield* readBodyWithCap(request, webhookMaxPayloadBytes)
	if (!bodyResult.ok) {
		yield* recordWebhookDelivery({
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
		const challengeResult = yield* handleWebhookSubscriptionChallenge({
			request,
			challenge: declared.challenge,
			resolveSecret: resolveChallengeSecret,
			bodyText,
		})
		if (challengeResult.kind === 'respond') {
			const accountBlock = yield* assertOwnerAllowsChallenge()
			if (accountBlock) return accountBlock
			return challengeResult.response
		}
	}

	const deletingResponse = yield* legacy('account.assertAccountWritable', () =>
		assertAccountWritable(env, liveEndpoint.userId),
	).pipe(
		Effect.as(null as Response | null),
		Effect.catch((error) => {
			if (!(error instanceof AccountDeletionInProgressError)) {
				return Effect.fail(error)
			}
			return Effect.gen(function* () {
				yield* recordWebhookDelivery({
					env,
					endpoint: liveEndpoint,
					kodyId: savedPackage.kodyId,
					outcome: 'rejected',
					httpStatus: 409,
					error: 'account_deleting',
					payloadBytes: bodyBytes.byteLength,
					startedAt: receivedAt,
					waitUntil,
				})
				return jsonResponse(
					{
						ok: false,
						error: {
							code: 'account_deleting',
							message: error.message,
						},
					},
					{ status: 409 },
				)
			})
		}),
	)
	if (deletingResponse) return deletingResponse

	const suspended = yield* legacy('account.isAccountSuspended', () =>
		isAccountSuspended({
			db: env.APP_DB,
			stableUserId: liveEndpoint.userId,
		}),
	)
	if (suspended) {
		yield* recordWebhookDelivery({
			env,
			endpoint: liveEndpoint,
			kodyId: savedPackage.kodyId,
			outcome: 'rejected',
			httpStatus: 403,
			error: accountSuspendedErrorCode,
			payloadBytes: bodyBytes.byteLength,
			startedAt: receivedAt,
			waitUntil,
		})
		return jsonResponse(
			{
				ok: false,
				error: {
					code: accountSuspendedErrorCode,
					message: accountSuspendedMessage,
				},
			},
			{ status: 403 },
		)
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

	let replayTimestampToken: string | undefined
	if (declared.replay?.timestampHeader) {
		const timestampFormat = declared.replay.timestampFormat
		if (!timestampFormat) {
			return yield* rejectUnauthorized('invalid_timestamp')
		}
		const parsedTimestamp = parseWebhookReplayTimestamp({
			headerValue: request.headers.get(declared.replay.timestampHeader),
			format: timestampFormat,
		})
		if (!parsedTimestamp.ok) {
			return yield* rejectUnauthorized(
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
			return yield* rejectUnauthorized('timestamp_outside_tolerance')
		}
		replayTimestampToken = parsedTimestamp.timestampToken
	}

	const replayDeliveryId = declared.replay?.deliveryIdHeader
		? request.headers.get(declared.replay.deliveryIdHeader)?.trim()
		: undefined
	if (declared.replay?.deliveryIdHeader && !replayDeliveryId) {
		return yield* rejectUnauthorized('missing_delivery_id')
	}

	// A declared HMAC scheme never falls back to URL-secret-only auth.
	// Webhooks that declare no verification are permanently supported as
	// `{ type: 'url-secret' }`: senders like Gmail Pub/Sub and Microsoft Graph
	// cannot sign. The log counts requests that rely on the implicit default,
	// even ones a later check rejects.
	const verification = webhookHmacVerification(declared.verification)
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
			return yield* rejectUnauthorized('missing_signature')
		}
		const resolvedSecrets = yield* resolveWebhookHmacVerificationSecrets({
			env,
			userId: liveEndpoint.userId,
			endpoint: liveEndpoint,
			verification,
		}).pipe(Effect.catch(() => Effect.succeed(null)))
		if (!resolvedSecrets) {
			return yield* rejectUnauthorized(
				verification.secretName
					? `verification_secret_missing:${verification.secretName}`
					: 'verification_secret_missing:package_owned_hmac',
			)
		}
		const hmacSecrets = resolvedSecrets.secrets
		const previousHmacSecretEncrypted =
			resolvedSecrets.previousHmacSecretEncrypted
		const signedPayload = verification.signedPayload ?? 'body'
		let hmacPayload = bodyBuffer
		if (signedPayload === 'timestamp.body') {
			if (!replayTimestampToken) {
				return yield* rejectUnauthorized('invalid_timestamp')
			}
			hmacPayload = buildWebhookTimestampBodyPayload({
				timestampToken: replayTimestampToken,
				body: bodyBuffer,
			})
		}
		const providedValues = providedWebhookHmacValues({
			provided,
			verificationHeader: headerName,
			timestampHeader: declared.replay?.timestampHeader,
			timestampFormat: declared.replay?.timestampFormat,
		})
		let matchedSecret: WebhookHmacVerificationSecret | null = null
		for (const secret of hmacSecrets) {
			if (verification.profile === 'standard-webhooks') {
				if (
					replayDeliveryId &&
					replayTimestampToken &&
					(yield* verifyStandardWebhookSignature({
						secret: secret.value,
						deliveryId: replayDeliveryId,
						timestampToken: replayTimestampToken,
						body: bodyBuffer,
						provided,
					}))
				) {
					matchedSecret = secret
					break
				}
				continue
			}
			for (const candidate of providedValues) {
				if (
					yield* verifyWebhookHmacSignature({
						algorithm: verification.type,
						secret: secret.value,
						body: hmacPayload,
						encoding: verification.encoding,
						prefix: verification.prefix,
						provided: candidate,
					})
				) {
					matchedSecret = secret
					break
				}
			}
			if (matchedSecret) break
		}
		if (!matchedSecret) {
			return yield* rejectUnauthorized('invalid_signature')
		}
		if (
			matchedSecret.source === 'stored' &&
			hmacSecrets[0]?.source === 'declared'
		) {
			console.warn('webhook-signature-matched-stored-secret-not-declared', {
				endpointId: liveEndpoint.id,
				secretName: verification.secretName,
			})
		}
		matchedHmacSource = matchedSecret.source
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
	]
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
		yield* recordWebhookDelivery({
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
			? yield* buildWebhookDeliveryIdempotencyKey({
					userId: liveEndpoint.userId,
					packageId: liveEndpoint.packageId,
					webhookName: liveEndpoint.webhookName,
					deliveryId: providerDeliveryId,
				})
			: `webhook:${liveEndpoint.id}:${deliveryId}`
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
		const plan = yield* legacy('enablements.planEnablementRuns', () =>
			planEnablementRuns({
				env,
				orgId: liveEndpoint.userId,
				packageId: liveEndpoint.packageId,
				trigger: { kind: 'webhook', instanceId: liveEndpoint.id },
			}),
		)
		if (plan.runs.length === 0) {
			yield* recordWebhookDelivery({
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
				yield* describeWebhookNotOn({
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
			const spilledKey = yield* storeWebhookDispatchPayload({
				kv: env.BUNDLE_ARTIFACTS_KV,
				userId: liveEndpoint.userId,
				deliveryId,
				body: bodyText,
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.error('webhook-dispatch-payload-store-failed', {
							endpointId: liveEndpoint.id,
							error,
						})
						return null
					}),
				),
			)
			if (!spilledKey) return dispatchUnavailableResponse()
			message = withSpilledWebhookDispatchPayload(message, spilledKey)
		}
		if (
			getWebhookDispatchQueueMessageBytes(message) >
			webhookDispatchQueueMessageMaxBytes
		) {
			if (message.payloadKvKey) {
				const key = message.payloadKvKey
				yield* deleteWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					key,
				}).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							console.error('webhook-dispatch-payload-delete-failed', {
								endpointId: liveEndpoint.id,
								error,
							})
						}),
					),
				)
			}
			yield* recordWebhookDelivery({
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
		const accepted = yield* markAckWebhookDelivery({
			env,
			delivery: ackDelivery,
			state: 'accepted',
			holdMs: webhookAckQueuedHoldMs,
			enablement: plan.runs[0],
		})
		if (!accepted) {
			if (message.payloadKvKey) {
				const key = message.payloadKvKey
				yield* deleteWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					key,
				}).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							console.error('webhook-dispatch-payload-delete-failed', {
								endpointId: liveEndpoint.id,
								error,
							})
						}),
					),
				)
			}
			console.error('webhook-dispatch-accept-record-failed', {
				endpointId: liveEndpoint.id,
				deliveryId,
			})
			return dispatchUnavailableResponse()
		}
		const enqueued = yield* enqueueWebhookDispatch({
			queue: env.WEBHOOK_DISPATCH_QUEUE,
			message,
		}).pipe(
			Effect.as(true),
			Effect.catch((error) =>
				Effect.gen(function* () {
					yield* recordWebhookDelivery({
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
						const key = message.payloadKvKey
						yield* deleteWebhookDispatchPayload({
							kv: env.BUNDLE_ARTIFACTS_KV,
							key,
						}).pipe(
							Effect.catch((deleteError) =>
								Effect.sync(() => {
									console.error('webhook-dispatch-payload-delete-failed', {
										endpointId: liveEndpoint.id,
										error: deleteError,
									})
								}),
							),
						)
					}
					console.error('webhook-dispatch-enqueue-failed', {
						endpointId: liveEndpoint.id,
						error,
					})
					return false
				}),
			),
		)
		if (!enqueued) return dispatchUnavailableResponse()
		yield* retirePreviousWebhookUrlIfConfirmed({
			env,
			endpoint: liveEndpoint,
			secretMatch,
		})
		yield* retirePreviousWebhookHmacIfConfirmed({
			env,
			endpoint: liveEndpoint,
			matchedSource: matchedHmacSource,
			previousHmacSecretEncrypted: observedPreviousHmacCiphertext,
		})
		return jsonResponse({ ok: true }, { status: 202 })
	}

	return yield* Effect.gen(function* () {
		yield* retirePreviousWebhookUrlIfConfirmed({
			env,
			endpoint: liveEndpoint,
			secretMatch,
		})
		const response = yield* dispatchWebhookInvocation({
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
		}).pipe(
			Effect.timeoutOrElse({
				duration: Duration.millis(webhookSyncInvocationTimeoutMs),
				orElse: () =>
					Effect.fail(new Error('Webhook sync invocation timed out.')),
			}),
		)
		if (response.status === 409) {
			yield* recordWebhookDelivery({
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
			})
			return jsonResponse(response.body, { status: 409 })
		}
		const ok = response.status >= 200 && response.status < 300
		const placementRefusal = ok
			? null
			: readCredentialPlacementRefusalFromInvocationBody(response.body)
		const deliveryRun = yield* recordWebhookDelivery({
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
		// must leave previous_* so providers still retrying the old key keep
		// working for the rest of the grace window.
		yield* retirePreviousWebhookHmacIfConfirmed({
			env,
			endpoint: liveEndpoint,
			matchedSource: matchedHmacSource,
			previousHmacSecretEncrypted: observedPreviousHmacCiphertext,
		})
		return jsonResponse(response.body, { status: response.status })
	}).pipe(
		Effect.catch((error) =>
			Effect.gen(function* () {
				const deliveryRun = yield* recordWebhookDelivery({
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
			}),
		),
	)
})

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
