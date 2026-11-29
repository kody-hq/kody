import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import {
	base64ToBytes,
	bytesToBase64,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import type {
	WebhookHmacAlgorithm,
	WebhookSignatureEncoding,
	WebhookTimestampFormat,
} from './types.ts'

const urlSecretBytes = 32
const unixIntegerPattern = /^\d+$/

export const hashWebhookUrlSecret = Effect.fn(
	'webhooks.crypto.hashWebhookUrlSecret',
)(function* (secret: string) {
	return yield* legacy('shared.sha256Hex', () => sha256Hex(secret))
})

export const generateWebhookUrlSecret = Effect.fn(
	'webhooks.crypto.generateWebhookUrlSecret',
)(function* () {
	const bytes = crypto.getRandomValues(new Uint8Array(urlSecretBytes))
	return bytesToBase64Url(bytes)
})

export const webhookUrlSecretMatches = Effect.fn(
	'webhooks.crypto.webhookUrlSecretMatches',
)(function* (input: { candidate: string; storedHash: string }) {
	const candidateHash = yield* hashWebhookUrlSecret(input.candidate)
	return yield* legacy('shared.timingSafeEqualString', () =>
		timingSafeEqualString(candidateHash, input.storedHash),
	)
})

/**
 * Compare the path secret against current and previous hashes. Both hashes
 * are compared when a previous hash is present so timing does not reveal
 * which generation matched.
 */
export const matchWebhookIngressUrlSecret = Effect.fn(
	'webhooks.crypto.matchWebhookIngressUrlSecret',
)(function* (input: {
	candidate: string
	currentHash: string
	previousHash: string | null
}): Effect.fn.Return<'current' | 'previous' | null, unknown> {
	const currentMatches = yield* webhookUrlSecretMatches({
		candidate: input.candidate,
		storedHash: input.currentHash,
	})
	const previousMatches = input.previousHash
		? yield* webhookUrlSecretMatches({
				candidate: input.candidate,
				storedHash: input.previousHash,
			})
		: false
	if (currentMatches) return 'current'
	if (previousMatches) return 'previous'
	return null
})

function hmacHashName(algorithm: WebhookHmacAlgorithm) {
	switch (algorithm) {
		case 'hmac-sha256':
			return 'SHA-256'
		case 'hmac-sha1':
			return 'SHA-1'
		default: {
			const exhaustive: never = algorithm
			throw new Error(`Unhandled HMAC algorithm: ${String(exhaustive)}`)
		}
	}
}

function encodeSignature(
	digest: ArrayBuffer,
	encoding: WebhookSignatureEncoding,
) {
	const bytes = new Uint8Array(digest)
	switch (encoding) {
		case 'hex':
			return toHex(bytes)
		case 'base64':
			return bytesToBase64(bytes)
		default: {
			const exhaustive: never = encoding
			throw new Error(`Unhandled signature encoding: ${String(exhaustive)}`)
		}
	}
}

export const computeWebhookHmacSignature = Effect.fn(
	'webhooks.crypto.computeWebhookHmacSignature',
)(function* (input: {
	algorithm: WebhookHmacAlgorithm
	secret: string | Uint8Array<ArrayBuffer>
	body: ArrayBuffer
	encoding: WebhookSignatureEncoding
	prefix?: string
}) {
	const key = yield* outbound(
		'webhooks.crypto.importHmacKey',
		() =>
			crypto.subtle.importKey(
				'raw',
				typeof input.secret === 'string'
					? new TextEncoder().encode(input.secret)
					: input.secret,
				{ name: 'HMAC', hash: hmacHashName(input.algorithm) },
				false,
				['sign'],
			),
		{ timeout: Duration.seconds(5) },
	)
	const digest = yield* outbound(
		'webhooks.crypto.signHmac',
		() => crypto.subtle.sign('HMAC', key, input.body),
		{ timeout: Duration.seconds(5) },
	)
	const encoded = encodeSignature(digest, input.encoding)
	return input.prefix ? `${input.prefix}${encoded}` : encoded
})

export const verifyWebhookHmacSignature = Effect.fn(
	'webhooks.crypto.verifyWebhookHmacSignature',
)(function* (input: {
	algorithm: WebhookHmacAlgorithm
	secret: string
	body: ArrayBuffer
	encoding: WebhookSignatureEncoding
	prefix?: string
	provided: string
}) {
	const expected = yield* computeWebhookHmacSignature({
		algorithm: input.algorithm,
		secret: input.secret,
		body: input.body,
		encoding: input.encoding,
		prefix: input.prefix,
	})
	return yield* legacy('shared.timingSafeEqualString', () =>
		timingSafeEqualString(expected, input.provided.trim()),
	)
})

export const verifyStandardWebhookSignature = Effect.fn(
	'webhooks.crypto.verifyStandardWebhookSignature',
)(function* (input: {
	secret: string
	deliveryId: string
	timestampToken: string
	body: ArrayBuffer
	provided: string
}) {
	if (
		!input.secret.startsWith('whsec_') ||
		!/^[A-Za-z0-9_-]{1,256}$/.test(input.deliveryId) ||
		!unixIntegerPattern.test(input.timestampToken) ||
		input.provided.length > 2048
	) {
		return false
	}
	const key = yield* Effect.try(() => {
		const encoded = input.secret.slice('whsec_'.length)
		const decoded = base64ToBytes(encoded)
		if (
			decoded.length < 24 ||
			decoded.length > 64 ||
			bytesToBase64(decoded) !== encoded
		) {
			return null
		}
		return decoded
	}).pipe(Effect.catch(() => Effect.succeed(null)))
	if (!key) return false
	const body = buildWebhookTimestampBodyPayload({
		timestampToken: `${input.deliveryId}.${input.timestampToken}`,
		body: input.body,
	})
	const expected = yield* computeWebhookHmacSignature({
		algorithm: 'hmac-sha256',
		secret: key,
		body,
		encoding: 'base64',
		prefix: 'v1,',
	})
	const signatures = input.provided
		.trim()
		.split(/\s+/)
		.filter((signature) => /^v1,[A-Za-z0-9+/]{43}=$/.test(signature))
	const matches = yield* Effect.forEach(
		signatures,
		(signature) =>
			legacy('shared.timingSafeEqualString', () =>
				timingSafeEqualString(expected, signature),
			),
		{ concurrency: 'unbounded' },
	)
	return matches.includes(true)
})

export function extractStripeSignatureParts(header: string): {
	timestampToken: string
	v1Signatures: Array<string>
} | null {
	let timestampToken: string | null = null
	const v1Signatures: Array<string> = []
	for (const part of header.split(',')) {
		const separator = part.indexOf('=')
		if (separator <= 0) continue
		const key = part.slice(0, separator).trim()
		const value = part.slice(separator + 1).trim()
		if (!value) continue
		if (key === 't' && unixIntegerPattern.test(value)) {
			timestampToken = value
			continue
		}
		if (key === 'v1') {
			v1Signatures.push(value)
		}
	}
	if (timestampToken == null) return null
	return { timestampToken, v1Signatures }
}

export function buildWebhookTimestampBodyPayload(input: {
	timestampToken: string
	body: ArrayBuffer
}): ArrayBuffer {
	const prefix = new TextEncoder().encode(`${input.timestampToken}.`)
	const bodyBytes = new Uint8Array(input.body)
	const combined = new Uint8Array(prefix.byteLength + bodyBytes.byteLength)
	combined.set(prefix, 0)
	combined.set(bodyBytes, prefix.byteLength)
	return combined.buffer
}

export const buildWebhookDeliveryIdempotencyKey = Effect.fn(
	'webhooks.crypto.buildWebhookDeliveryIdempotencyKey',
)(function* (input: {
	userId: string
	packageId: string
	webhookName: string
	deliveryId: string
}) {
	return yield* legacy('shared.sha256Hex', () =>
		sha256Hex(
			`${input.userId}${input.packageId}${input.webhookName}${input.deliveryId}`,
		),
	)
})

export function isWebhookTimestampWithinTolerance(input: {
	timestampMs: number
	nowMs: number
	toleranceSeconds: number
}) {
	return (
		Math.abs(input.nowMs - input.timestampMs) <= input.toleranceSeconds * 1000
	)
}

export type ParsedWebhookReplayTimestamp =
	| { ok: true; timestampMs: number; timestampToken: string }
	| { ok: false; reason: 'missing' | 'unparseable' }

export function parseWebhookReplayTimestamp(input: {
	headerValue: string | null
	format: WebhookTimestampFormat
}): ParsedWebhookReplayTimestamp {
	const header = input.headerValue?.trim() ?? ''
	if (!header) return { ok: false, reason: 'missing' }

	switch (input.format) {
		case 'unix-seconds': {
			if (!unixIntegerPattern.test(header)) {
				return { ok: false, reason: 'unparseable' }
			}
			const seconds = Number(header)
			if (!Number.isSafeInteger(seconds)) {
				return { ok: false, reason: 'unparseable' }
			}
			return {
				ok: true,
				timestampMs: seconds * 1000,
				timestampToken: header,
			}
		}
		case 'unix-millis': {
			if (!unixIntegerPattern.test(header)) {
				return { ok: false, reason: 'unparseable' }
			}
			const millis = Number(header)
			if (!Number.isSafeInteger(millis)) {
				return { ok: false, reason: 'unparseable' }
			}
			return { ok: true, timestampMs: millis, timestampToken: header }
		}
		case 'iso-8601': {
			const timestampMs = Date.parse(header)
			if (!Number.isFinite(timestampMs)) {
				return { ok: false, reason: 'unparseable' }
			}
			return { ok: true, timestampMs, timestampToken: header }
		}
		case 'stripe-signature': {
			const parsed = extractStripeSignatureParts(header)
			if (!parsed) return { ok: false, reason: 'unparseable' }
			const seconds = Number(parsed.timestampToken)
			if (!Number.isSafeInteger(seconds)) {
				return { ok: false, reason: 'unparseable' }
			}
			return {
				ok: true,
				timestampMs: seconds * 1000,
				timestampToken: parsed.timestampToken,
			}
		}
		default: {
			const exhaustive: never = input.format
			throw new Error(
				`Unhandled webhook timestamp format: ${String(exhaustive)}`,
			)
		}
	}
}

export function providedWebhookHmacValues(input: {
	provided: string
	verificationHeader: string
	timestampHeader?: string
	timestampFormat?: WebhookTimestampFormat
}): Array<string> {
	const trimmed = input.provided.trim()
	if (
		input.timestampFormat === 'stripe-signature' &&
		input.timestampHeader &&
		input.verificationHeader.toLowerCase() ===
			input.timestampHeader.toLowerCase()
	) {
		const parsed = extractStripeSignatureParts(input.provided)
		if (parsed && parsed.v1Signatures.length > 0) {
			return parsed.v1Signatures
		}
	}
	return [trimmed]
}
