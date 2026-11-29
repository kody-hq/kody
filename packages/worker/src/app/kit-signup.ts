import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
/**
 * Kit (kit.com) signup tagging helpers.
 *
 * When someone creates a Kody account and already exists as a Kit subscriber,
 * tag them `signed_up::kody`. Existing tags are left alone — Kit tags are
 * additive.
 *
 * Auth uses the `X-Kit-Api-Key` header against `https://api.kit.com/v4`.
 */

export const KIT_API_BASE_URL = 'https://api.kit.com/v4'

/** Kit tag `signed_up::kody` — override with `KIT_SIGNED_UP_TAG_ID` if needed. */
export const DEFAULT_KIT_SIGNED_UP_TAG_ID = 21252175

/** Bound Kit round-trips so a hung upstream cannot pin a Worker request. */
export const KIT_SIGNUP_REQUEST_TIMEOUT_MS = 8_000

export type TagExistingKitSubscriberOnSignupInput = {
	apiKey: string
	email: string
	tagId?: number
	timeoutMs?: number
}

export type TagExistingKitSubscriberOnSignupResult =
	| { tagged: true; subscriberId: number }
	| { tagged: false; reason: 'not_found' }

export class KitSignupError extends Error {
	readonly status: number | null
	readonly kind: 'client' | 'server' | 'network'

	constructor(
		message: string,
		options: { status?: number | null; kind: KitSignupError['kind'] },
	) {
		super(message)
		this.name = 'KitSignupError'
		this.status = options.status ?? null
		this.kind = options.kind
	}
}

type KitSubscriber = {
	id?: number
	email_address?: string
}

type KitSubscriberPayload = {
	subscriber?: KitSubscriber
	subscribers?: Array<KitSubscriber>
	errors?: Array<string>
}

function kitHeaders(apiKey: string): HeadersInit {
	return {
		Accept: 'application/json',
		'Content-Type': 'application/json',
		'X-Kit-Api-Key': apiKey,
	}
}

const readKitJson = Effect.fn('kit-signup.readKitJson')(function* (
	response: Response,
): Effect.fn.Return<KitSubscriberPayload | null, unknown> {
	return yield* Effect.gen(function* () {
		return (yield* legacy('kit-signup.json', () =>
			response.json(),
		)) as KitSubscriberPayload
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})

function kitErrorMessage(
	payload: KitSubscriberPayload | null,
	fallback: string,
) {
	const first = payload?.errors?.[0]
	return typeof first === 'string' && first.trim() ? first : fallback
}

function classifyHttpKind(status: number): 'client' | 'server' {
	return status >= 500 ? 'server' : 'client'
}

function isAbortError(error: unknown) {
	return (
		(error instanceof DOMException && error.name === 'TimeoutError') ||
		(error instanceof Error && error.name === 'AbortError')
	)
}

const kitFetch = Effect.fn('kit-signup.kitFetch')(function* (
	url: string,
	init: RequestInit,
	timeoutMs: number,
): Effect.fn.Return<Response, unknown> {
	return yield* Effect.gen(function* () {
		return yield* outbound(
			'kit-signup.fetch',
			() =>
				fetch(url, {
					...init,
					signal: AbortSignal.timeout(timeoutMs),
				}),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (isAbortError(error)) {
					return yield* Effect.fail(
						new KitSignupError('Kit request timed out.', {
							status: null,
							kind: 'network',
						}),
					)
				}
				return yield* Effect.fail(
					new KitSignupError('Kit request failed.', {
						status: null,
						kind: 'network',
					}),
				)
			}),
		),
	)
})

/**
 * If the email already exists in Kit, apply the signed-up tag. Does not create
 * subscribers and does not remove other tags.
 */
export const tagExistingKitSubscriberOnSignup = Effect.fn(
	'kit-signup.tagExistingKitSubscriberOnSignup',
)(function* (
	input: TagExistingKitSubscriberOnSignupInput,
): Effect.fn.Return<TagExistingKitSubscriberOnSignupResult, unknown> {
	const tagId = input.tagId ?? DEFAULT_KIT_SIGNED_UP_TAG_ID
	const timeoutMs = input.timeoutMs ?? KIT_SIGNUP_REQUEST_TIMEOUT_MS
	const headers = kitHeaders(input.apiKey)

	const lookupUrl = `${KIT_API_BASE_URL}/subscribers?email_address=${encodeURIComponent(input.email)}`
	const lookupResponse = yield* kitFetch(
		lookupUrl,
		{ method: 'GET', headers },
		timeoutMs,
	)
	const lookupPayload = yield* readKitJson(lookupResponse)
	if (!lookupResponse.ok) {
		return yield* Effect.fail(
			new KitSignupError(
				kitErrorMessage(
					lookupPayload,
					`Kit subscriber lookup failed (${lookupResponse.status}).`,
				),
				{
					status: lookupResponse.status,
					kind: classifyHttpKind(lookupResponse.status),
				},
			),
		)
	}

	const existing = lookupPayload?.subscribers?.find(
		(subscriber) => typeof subscriber.id === 'number',
	)
	if (typeof existing?.id !== 'number') {
		return { tagged: false, reason: 'not_found' }
	}

	const tagResponse = yield* kitFetch(
		`${KIT_API_BASE_URL}/tags/${tagId}/subscribers`,
		{
			method: 'POST',
			headers,
			body: JSON.stringify({
				email_address: input.email,
			}),
		},
		timeoutMs,
	)
	const tagPayload = yield* readKitJson(tagResponse)
	if (!tagResponse.ok) {
		return yield* Effect.fail(
			new KitSignupError(
				kitErrorMessage(
					tagPayload,
					`Kit signed-up tag failed (${tagResponse.status}).`,
				),
				{
					status: tagResponse.status,
					kind: classifyHttpKind(tagResponse.status),
				},
			),
		)
	}

	return { tagged: true, subscriberId: existing.id }
})

function resolvePositiveIntId(
	raw: string | undefined,
	fallback: number,
): number | null {
	if (raw === undefined) return fallback
	const trimmed = raw.trim()
	if (!trimmed) return fallback
	if (!/^\d+$/.test(trimmed)) return null
	const parsed = Number.parseInt(trimmed, 10)
	if (!Number.isSafeInteger(parsed) || parsed <= 0) return null
	return parsed
}

export function resolveKitSignedUpTagId(
	raw: string | undefined,
): number | null {
	return resolvePositiveIntId(raw, DEFAULT_KIT_SIGNED_UP_TAG_ID)
}

/**
 * Best-effort signup side effect: when Kit is configured and the email already
 * exists there, apply `signed_up::kody`. Failures are logged and never thrown.
 */
export const maybeTagKitSubscriberOnSignup = Effect.fn(
	'kit-signup.maybeTagKitSubscriberOnSignup',
)(function* (input: {
	env: Pick<Env, 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'>
	email: string
}): Effect.fn.Return<void, unknown> {
	const apiKey = input.env.KIT_API_KEY?.trim()
	if (!apiKey) return

	const tagId = resolveKitSignedUpTagId(input.env.KIT_SIGNED_UP_TAG_ID)
	if (tagId === null) {
		console.warn(
			'Skipping Kit signed-up tagging: KIT_SIGNED_UP_TAG_ID is invalid.',
		)
		return
	}

	yield* Effect.gen(function* () {
		yield* tagExistingKitSubscriberOnSignup({
			apiKey,
			email: input.email,
			tagId,
		})
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('Failed to tag Kit subscriber on signup:', error)
			}),
		),
	)
})
