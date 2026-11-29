// effect-edge: key memoization loader must return a Promise
/**
 * Read grants for R2-stored Wasm in CLI `--local` package graphs. A graph
 * names such a module by sha256 plus a grant it signed after the caller's
 * imports passed their access checks, so a hash alone never reads a private
 * binary. A grant is a bearer capability for one binary until it expires.
 */
import {
	base64UrlToBytes,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { z } from 'zod'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

const grantPrefix = 'kwg1.'
// Matches the package binding lifetime: one graph serves one local run.
const grantLifetimeMs = 24 * 60 * 60 * 1000
const signingInfo = new TextEncoder().encode(
	'kody/local-execute-package-wasm-grant/v1',
)

const grantPayloadSchema = z.object({
	sha: z.string().regex(/^[0-9a-f]{64}$/),
	org: z.string().min(1),
	actor: z.string().min(1).nullable(),
	exp: z.number(),
})

const signingKey = isolateMemoByKey((secretStoreKey) =>
	runEdge(
		Effect.gen(function* () {
			const base = yield* outbound(
				'grant.importKey',
				() =>
					crypto.subtle.importKey(
						'raw',
						new TextEncoder().encode(secretStoreKey),
						'HKDF',
						false,
						['deriveKey'],
					),
				{ timeout: 'Infinity' },
			)
			return yield* outbound(
				'grant.deriveKey',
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
				{ timeout: 'Infinity' },
			)
		}),
	),
)

export const signLocalExecuteWasmGrant = Effect.fn(
	'local-execute-package-wasm-grant.signLocalExecuteWasmGrant',
)(function* (input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	sha256: string
	subject: { org: string; actor: string | null }
	now?: number
}) {
	const payload: z.infer<typeof grantPayloadSchema> = {
		sha: input.sha256,
		org: input.subject.org,
		actor: input.subject.actor,
		exp: (input.now ?? (yield* Clock.currentTimeMillis)) + grantLifetimeMs,
	}
	const body = bytesToBase64Url(
		new TextEncoder().encode(JSON.stringify(payload)),
	)
	const key = yield* legacy('grant.signingKey', () =>
		signingKey(input.env.SECRET_STORE_KEY),
	)
	const signature = yield* outbound(
		'grant.sign',
		() => crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
	return `${grantPrefix}${body}.${bytesToBase64Url(new Uint8Array(signature))}`
})

/** True when `token` is an unexpired grant this origin signed for `sha256`. */
export const verifyLocalExecuteWasmGrant = Effect.fn(
	'local-execute-package-wasm-grant.verifyLocalExecuteWasmGrant',
)(function* (input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	token: string | null
	sha256: string
	now?: number
}) {
	const token = input.token?.trim() ?? ''
	if (!token.startsWith(grantPrefix)) return false
	const [body, signature, extra] = token.slice(grantPrefix.length).split('.')
	if (!body || !signature || extra !== undefined) return false
	return yield* Effect.gen(function* () {
		const key = yield* legacy('grant.signingKey', () =>
			signingKey(input.env.SECRET_STORE_KEY),
		)
		const valid = yield* outbound(
			'grant.verify',
			() =>
				crypto.subtle.verify(
					'HMAC',
					key,
					base64UrlToBytes(signature),
					new TextEncoder().encode(body),
				),
			{ timeout: 'Infinity' },
		)
		if (!valid) return false
		const grant = grantPayloadSchema.safeParse(
			yield* Effect.try(() =>
				JSON.parse(new TextDecoder().decode(base64UrlToBytes(body))),
			),
		)
		return (
			grant.success &&
			grant.data.sha === input.sha256 &&
			grant.data.exp > (input.now ?? (yield* Clock.currentTimeMillis))
		)
	}).pipe(Effect.orElseSucceed(() => false))
})
