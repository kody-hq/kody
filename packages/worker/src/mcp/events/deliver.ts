import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { bytesToBase64Url } from '@kody-internal/shared/base64.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	mcpEventDeliveryRetryDelaysMs,
	mcpEventPayloadMaxBytes,
	type McpEventDeliveryErrorCategory,
} from './constants.ts'
import { buildSignedWebhookHeaders } from './signing.ts'
import { fetchMcpEventCallback, McpEventCallbackUrlError } from './ssrf.ts'

/** Webhook body for one event (draft `EventOccurrence`). */
export type McpEventOccurrence = {
	eventId: string
	name: string
	timestamp: string
	data: Record<string, unknown>
	/** Package events have no replay, so the watermark is always null. */
	cursor: null
}

type CallbackAttemptResult =
	| { ok: true; response: Response }
	| {
			ok: false
			error: McpEventDeliveryErrorCategory
			retryable: boolean
	  }

export class McpEventCallbackVerificationError extends Error {
	readonly reason: McpEventDeliveryErrorCategory
	constructor(reason: McpEventDeliveryErrorCategory) {
		super(`Callback endpoint verification failed: ${reason}.`)
		this.name = 'McpEventCallbackVerificationError'
		this.reason = reason
	}
}

/**
 * Stable across queue redeliveries and fan-out retries so receivers can
 * dedupe on `webhook-id`: derived from the emitting package and the
 * emitter's idempotency key.
 */
export const buildMcpEventId = Effect.fn('events-deliver.buildMcpEventId')(
	function* (input: {
		sourcePackageId: string
		topic: string
		idempotencyKey: string
	}) {
		const digest = yield* outbound(
			'crypto.subtle.digest',
			() =>
				crypto.subtle.digest(
					'SHA-256',
					new TextEncoder().encode(canonicalJsonStringify(input)),
				),
			{ timeout: Duration.seconds(10) },
		)
		return `evt_${toHex(new Uint8Array(digest)).slice(0, 32)}`
	},
)

export function serializeMcpEventOccurrence(
	occurrence: McpEventOccurrence,
): string {
	const body = JSON.stringify(occurrence)
	const bytes = new TextEncoder().encode(body).byteLength
	if (bytes > mcpEventPayloadMaxBytes) {
		throw new Error(
			`MCP event ${occurrence.name} body is ${bytes} bytes; the webhook maximum is ${mcpEventPayloadMaxBytes} bytes.`,
		)
	}
	return body
}

function categorizeFetchError(rawError: unknown): CallbackAttemptResult {
	const error =
		rawError instanceof OutboundCallError ? outboundCause(rawError) : rawError
	if (error instanceof McpEventCallbackUrlError) {
		return { ok: false, error: 'connection_refused', retryable: false }
	}
	const name = error instanceof Error ? error.name : ''
	if (name === 'TimeoutError' || name === 'AbortError') {
		return { ok: false, error: 'timeout', retryable: true }
	}
	const message = error instanceof Error ? error.message : String(error)
	if (/tls|ssl|certificate/i.test(message)) {
		return { ok: false, error: 'tls_error', retryable: true }
	}
	return { ok: false, error: 'connection_refused', retryable: true }
}

const cancelResponseBody = (response: Response) =>
	response.body
		? outbound('events.cancelResponseBody', () => response.body!.cancel(), {
				timeout: Duration.seconds(5),
			}).pipe(Effect.catch(() => Effect.void))
		: Effect.void

const postSignedCallback = Effect.fn('events-deliver.postSignedCallback')(
	function* (input: {
		url: string
		subscriptionId: string
		webhookId: string
		body: string
		secrets: ReadonlyArray<string>
	}) {
		// Fresh timestamp + signature per attempt so retries pass the receiver's
		// freshness window.
		const headers = yield* buildSignedWebhookHeaders({
			secrets: input.secrets,
			webhookId: input.webhookId,
			subscriptionId: input.subscriptionId,
			body: input.body,
		})
		const fetched = yield* fetchMcpEventCallback(input.url, {
			headers,
			body: input.body,
		}).pipe(
			Effect.map((response): CallbackAttemptResult => ({ ok: true, response })),
			Effect.catch((error) => Effect.succeed(categorizeFetchError(error))),
		)
		if (!fetched.ok) return fetched
		const { response } = fetched
		if (response.status >= 200 && response.status < 300) {
			return { ok: true, response } satisfies CallbackAttemptResult
		}
		yield* cancelResponseBody(response)
		if (response.status === 410 || response.status === 413) {
			return {
				ok: false,
				error: 'http_4xx',
				retryable: false,
			} satisfies CallbackAttemptResult
		}
		return {
			ok: false,
			error: response.status >= 500 ? 'http_5xx' : 'http_4xx',
			retryable: true,
		} satisfies CallbackAttemptResult
	},
)

export type McpEventDeliveryResult =
	| { ok: true; attempts: number }
	| { ok: false; attempts: number; error: McpEventDeliveryErrorCategory }

/**
 * POST one signed occurrence with bounded exponential backoff. 410 and 413
 * end the attempt loop for this event (the subscription is unaffected).
 */
export const deliverMcpEventOccurrence = Effect.fn(
	'events-deliver.deliverMcpEventOccurrence',
)(function* (input: {
	subscriptionId: string
	callbackUrl: string
	secrets: ReadonlyArray<string>
	occurrence: McpEventOccurrence
	body?: string
}) {
	const body =
		input.body ??
		(yield* Effect.try({
			try: () => serializeMcpEventOccurrence(input.occurrence),
			catch: (cause) =>
				cause instanceof Error ? cause : new Error(String(cause)),
		}))
	let attempts = 0
	let lastError: McpEventDeliveryErrorCategory = 'connection_refused'
	for (
		let attempt = 0;
		attempt <= mcpEventDeliveryRetryDelaysMs.length;
		attempt++
	) {
		if (attempt > 0) {
			yield* Effect.sleep(
				Duration.millis(mcpEventDeliveryRetryDelaysMs[attempt - 1]!),
			)
		}
		attempts += 1
		const result = yield* postSignedCallback({
			url: input.callbackUrl,
			subscriptionId: input.subscriptionId,
			webhookId: input.occurrence.eventId,
			body,
			secrets: input.secrets,
		})
		if (result.ok) {
			yield* cancelResponseBody(result.response)
			return { ok: true, attempts } satisfies McpEventDeliveryResult
		}
		lastError = result.error
		if (!result.retryable) break
	}
	return {
		ok: false,
		attempts,
		error: lastError,
	} satisfies McpEventDeliveryResult
})

/**
 * Anti-flooding handshake before activating delivery: POST a signed
 * `verification` envelope with a single-use challenge and require a 2xx
 * echo, compared in constant time. Fails with
 * {@link McpEventCallbackVerificationError} with a draft `lastError`
 * category; raw endpoint responses never leave this function.
 */
export const verifyMcpEventCallback = Effect.fn(
	'events-deliver.verifyMcpEventCallback',
)(function* (input: {
	callbackUrl: string
	subscriptionId: string
	secret: string
}) {
	const challenge = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)))
	const result = yield* postSignedCallback({
		url: input.callbackUrl,
		subscriptionId: input.subscriptionId,
		webhookId: `msg_verification_${crypto.randomUUID()}`,
		body: JSON.stringify({ type: 'verification', challenge }),
		secrets: [input.secret],
	})
	if (!result.ok) {
		return yield* Effect.fail(
			new McpEventCallbackVerificationError(result.error),
		)
	}
	const json = yield* outbound(
		'events.verifyMcpEventCallback.json',
		() => result.response.json() as Promise<{ challenge?: unknown }>,
		{ timeout: Duration.seconds(10) },
	).pipe(
		Effect.mapError(
			() => new McpEventCallbackVerificationError('challenge_failed'),
		),
	)
	const echoed = json?.challenge
	if (typeof echoed !== 'string') {
		return yield* Effect.fail(
			new McpEventCallbackVerificationError('challenge_failed'),
		)
	}
	const matches = yield* legacy('shared.timingSafeEqualString', () =>
		timingSafeEqualString(echoed, challenge),
	).pipe(
		Effect.mapError(
			() => new McpEventCallbackVerificationError('challenge_failed'),
		),
	)
	if (!matches) {
		return yield* Effect.fail(
			new McpEventCallbackVerificationError('challenge_failed'),
		)
	}
})
