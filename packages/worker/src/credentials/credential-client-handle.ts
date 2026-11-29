/**
 * The opaque handle a `credential()` client carries (ADR 0068). It names one
 * credential pick and is signed by the host, so code can pass it around but
 * cannot forge one or point it at another credential. It is bound to one run
 * (`binding`), its org and actor, and expires; it holds no value. Every use
 * still goes through `resolveCredential`, which authorizes again.
 */
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { z } from 'zod'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { packageCredentialKindValues } from '#worker/package-registry/types.ts'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { createCredentialEffectLru } from './credential-effect-cache.ts'

const handlePrefix = 'kch1.'
const handleLifetimeMs = 12 * 60 * 60 * 1000
const signingInfo = new TextEncoder().encode('kody/credential-client-handle/v1')

const handlePayloadSchema = z.object({
	id: z.string().min(1),
	kind: z.enum(packageCredentialKindValues),
	name: z.string(),
	scope: z.enum(['org', 'personal']),
	org: z.string().min(1),
	actor: z.string().min(1),
	binding: z.string().min(1),
	/**
	 * Deprecated no-op. Kept so handles stamped before publisher authority
	 * still parse. Verification ignores it.
	 */
	ownerCredentialForVisitors: z.literal(true).optional(),
	needKey: z.string().min(1).max(100).optional(),
	/**
	 * Opened as a package app's runs-as person: `actor` is that person, and
	 * each use re-checks they still run the app.
	 */
	runsAs: z.literal(true).optional(),
	/**
	 * Opened for a legacy visitor need: each use re-checks the visitor's live
	 * consent for it.
	 * Permanent: stored data or clients from before this change still exist.
	 */
	visitorNeed: z.string().min(1).max(100).optional(),
	/**
	 * Opened on an executor credential: each use re-checks consent and the
	 * credential mapping on the visitor's live grant.
	 */
	executorNeed: z.string().min(1).max(100).optional(),
	exp: z.number(),
})

export type CredentialClientHandle = z.infer<typeof handlePayloadSchema>

/**
 * What a handle is bound to: one hosted run, or one CapabilityProxy
 * credential for CLI `--local`, which has no run on the host.
 */
export function capabilityProxyCredentialClientBinding(
	request: RequestContext,
) {
	return `proxy:${request.credential.kind}:${request.credential.id ?? 'none'}`
}

export function newRunCredentialClientBinding() {
	return `run:${crypto.randomUUID()}`
}

const signingKeys = isolateCollection(
	createCredentialEffectLru<CryptoKey>({
		ttlMs: Number.POSITIVE_INFINITY,
		limit: 64,
	}),
)
const deriveSigningKey = Effect.fn('credential-client-handle.deriveSigningKey')(
	function* (secretStoreKey: string) {
		const base = yield* outbound(
			'credential-client-handle.crypto.subtle.importKey',
			() =>
				crypto.subtle.importKey(
					'raw',
					new TextEncoder().encode(secretStoreKey),
					'HKDF',
					false,
					['deriveKey'],
				),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
		return yield* outbound(
			'credential-client-handle.crypto.subtle.deriveKey',
			() =>
				crypto.subtle.deriveKey(
					{
						name: 'HKDF',
						hash: 'SHA-256',
						salt: new Uint8Array(),
						info: signingInfo,
					},
					base,
					{ name: 'HMAC', hash: 'SHA-256', length: 256 },
					false,
					['sign', 'verify'],
				),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
	},
)
const signingKey = (secretStoreKey: string) =>
	signingKeys.getOrCreate(secretStoreKey, deriveSigningKey(secretStoreKey))

export const signCredentialClientHandle = Effect.fn(
	'credential-client-handle.signCredentialClientHandle',
)(function* (input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	handle: Omit<CredentialClientHandle, 'exp'>
	now?: number
}) {
	// Verify refuses an empty binding, so a handle signed with one could
	// never be used. Refuse to issue it instead.
	if (!input.handle.binding.trim()) {
		return yield* Effect.fail(
			new Error('A credential client handle needs a run binding.'),
		)
	}
	const payload: CredentialClientHandle = {
		...input.handle,
		exp: (input.now ?? (yield* Clock.currentTimeMillis)) + handleLifetimeMs,
	}
	const body = bytesToBase64Url(
		new TextEncoder().encode(JSON.stringify(payload)),
	)
	const signature = yield* Effect.gen(function* () {
		const operationValue1 = yield* signingKey(input.env.SECRET_STORE_KEY)
		return yield* outbound(
			'credential-client-handle.crypto.subtle.sign',
			() =>
				crypto.subtle.sign(
					'HMAC',
					operationValue1,
					new TextEncoder().encode(body),
				),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
	})
	return `${handlePrefix}${body}.${bytesToBase64Url(new Uint8Array(signature))}`
})

export class CredentialClientHandleError extends Error {
	constructor() {
		super(
			'This credential client is not valid here. Clients work only in the run that opened them; call credential() again.',
		)
		this.name = 'CredentialClientHandleError'
	}
}

/**
 * The handle's pick when its signature holds, it has not expired, and it was
 * opened by this actor in this org for this run. Otherwise it throws, without
 * saying which check failed. `ownerCredentialForVisitors` on a handle is
 * ignored.
 */
export const verifyCredentialClientHandle = Effect.fn(
	'credential-client-handle.verifyCredentialClientHandle',
)(function* (input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	token: string
	request: RequestContext | null
	binding: string | null | undefined
	/** Package apps: the live runs-as person, for a `runsAs` handle. */
	runsAsRequest?: () => Effect.Effect<RequestContext | null, unknown>
	/** Package apps: the visitor, while their consent covers this need. */
	visitorNeedRequest?: (
		needKey: string,
	) => Effect.Effect<RequestContext | null, unknown>
	/** Package apps: the visitor grant authorizing this need. */
	visitorNeedGrant?: (
		needKey: string,
	) => Effect.Effect<
		{ request: RequestContext; grantId: string } | null,
		unknown
	>
	now?: number
}): Effect.fn.Return<CredentialClientHandle, unknown> {
	const fail = () => new CredentialClientHandleError()
	const { token, binding } = input
	if (!binding || !token.startsWith(handlePrefix)) {
		return yield* Effect.fail(fail())
	}
	const [body, signature, extra] = token.slice(handlePrefix.length).split('.')
	if (!body || !signature || extra !== undefined)
		return yield* Effect.fail(fail())
	let valid = false
	{
		yield* Effect.gen(function* () {
			valid = yield* Effect.gen(function* () {
				const operationValue2 = yield* signingKey(input.env.SECRET_STORE_KEY)
				return yield* outbound(
					'credential-client-handle.crypto.subtle.verify',
					() =>
						crypto.subtle.verify(
							'HMAC',
							operationValue2,
							base64UrlToBytes(signature),
							new TextEncoder().encode(body),
						),
					{ timeout: '30 seconds' },
				).pipe(Effect.mapError(outboundCause))
			})
		}).pipe(
			Effect.catchCauseIf(
				(cause) => !Cause.hasInterruptsOnly(cause),
				() =>
					Effect.gen(function* () {
						return yield* Effect.fail(fail())
					}),
			),
		)
	}
	if (!valid) return yield* Effect.fail(fail())
	let parsed: unknown
	{
		yield* Effect.sync(() => {
			parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(body)))
		}).pipe(
			Effect.catchCauseIf(
				(cause) => !Cause.hasInterruptsOnly(cause),
				() =>
					Effect.gen(function* () {
						return yield* Effect.fail(fail())
					}),
			),
		)
	}
	const handle = handlePayloadSchema.safeParse(parsed)
	if (
		!handle.success ||
		handle.data.exp <= (input.now ?? (yield* Clock.currentTimeMillis)) ||
		handle.data.binding !== binding
	) {
		return yield* Effect.fail(fail())
	}
	const { runsAs, executorNeed, visitorNeed } = handle.data
	const request = runsAs
		? input.runsAsRequest == null
			? null
			: yield* input.runsAsRequest()
		: executorNeed
			? ((input.visitorNeedGrant == null
					? null
					: yield* input.visitorNeedGrant(executorNeed)
				)?.request ?? null)
			: visitorNeed
				? ((input.visitorNeedGrant == null
						? null
						: yield* input.visitorNeedGrant(visitorNeed)
					)?.request ??
					(input.visitorNeedRequest == null
						? null
						: yield* input.visitorNeedRequest(visitorNeed)))
				: input.request
	if (
		!request?.actor ||
		handle.data.org !== request.org.id ||
		handle.data.actor !== request.actor.userId
	) {
		return yield* Effect.fail(fail())
	}
	return handle.data
})
