import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'

/**
 * Standard Webhooks symmetric signing for MCP event deliveries:
 * `webhook-signature: v1,<base64(HMAC-SHA256(key, id.timestamp.body))>` where
 * `key` is the base64-decoded remainder of a `whsec_` secret.
 * https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
 */

const secretPrefix = 'whsec_'
const minSecretBytes = 24
const maxSecretBytes = 64
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/

export class InvalidWebhookSecretError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'InvalidWebhookSecretError'
	}
}

/**
 * Decode a `whsec_` secret to its key bytes. Throws
 * {@link InvalidWebhookSecretError} for any value the draft requires servers
 * to reject with InvalidParams.
 */
export function decodeWebhookSecret(secret: string): Uint8Array<ArrayBuffer> {
	if (!secret.startsWith(secretPrefix)) {
		throw new InvalidWebhookSecretError(
			`delivery.secret must start with "${secretPrefix}".`,
		)
	}
	const encoded = secret.slice(secretPrefix.length)
	if (!base64Pattern.test(encoded) || encoded.length % 4 !== 0) {
		throw new InvalidWebhookSecretError(
			'delivery.secret must be "whsec_" followed by standard base64.',
		)
	}
	const bytes = base64ToBytes(encoded)
	if (bytes.byteLength < minSecretBytes || bytes.byteLength > maxSecretBytes) {
		throw new InvalidWebhookSecretError(
			`delivery.secret must decode to ${minSecretBytes}-${maxSecretBytes} bytes (got ${bytes.byteLength}).`,
		)
	}
	return bytes
}

export const signWebhookPayload = Effect.fn(
	'events-signing.signWebhookPayload',
)(function* (input: {
	secret: string
	webhookId: string
	timestampSeconds: number
	body: string
}) {
	const keyBytes = yield* Effect.try({
		try: () => decodeWebhookSecret(input.secret),
		catch: (cause) =>
			cause instanceof Error
				? cause
				: new InvalidWebhookSecretError(String(cause)),
	})
	const key = yield* outbound(
		'crypto.subtle.importKey',
		() =>
			crypto.subtle.importKey(
				'raw',
				keyBytes,
				{ name: 'HMAC', hash: 'SHA-256' },
				false,
				['sign'],
			),
		{ timeout: Duration.seconds(10) },
	)
	const signature = yield* outbound(
		'crypto.subtle.sign',
		() =>
			crypto.subtle.sign(
				'HMAC',
				key,
				new TextEncoder().encode(
					`${input.webhookId}.${input.timestampSeconds}.${input.body}`,
				),
			),
		{ timeout: Duration.seconds(10) },
	)
	return `v1,${bytesToBase64(new Uint8Array(signature))}`
})

/**
 * `webhook-signature` header value. Multiple secrets (rotation grace) yield
 * space-delimited signatures; receivers accept if any verifies.
 */
export const buildWebhookSignatureHeader = Effect.fn(
	'events-signing.buildWebhookSignatureHeader',
)(function* (input: {
	secrets: ReadonlyArray<string>
	webhookId: string
	timestampSeconds: number
	body: string
}) {
	if (input.secrets.length === 0) {
		return yield* Effect.fail(
			new Error('At least one webhook signing secret is required.'),
		)
	}
	const signatures = yield* Effect.forEach(
		input.secrets,
		(secret) =>
			signWebhookPayload({
				secret,
				webhookId: input.webhookId,
				timestampSeconds: input.timestampSeconds,
				body: input.body,
			}),
		{ concurrency: 'unbounded' },
	)
	return signatures.join(' ')
})

export const buildSignedWebhookHeaders = Effect.fn(
	'events-signing.buildSignedWebhookHeaders',
)(function* (input: {
	secrets: ReadonlyArray<string>
	webhookId: string
	subscriptionId: string
	body: string
	now?: Date
}) {
	const nowMs = input.now ? input.now.getTime() : yield* Clock.currentTimeMillis
	const timestampSeconds = Math.floor(nowMs / 1000)
	const signature = yield* buildWebhookSignatureHeader({
		secrets: input.secrets,
		webhookId: input.webhookId,
		timestampSeconds,
		body: input.body,
	})
	return {
		'Content-Type': 'application/json',
		'webhook-id': input.webhookId,
		'webhook-timestamp': String(timestampSeconds),
		'webhook-signature': signature,
		'X-MCP-Subscription-Id': input.subscriptionId,
	} as Record<string, string>
})
