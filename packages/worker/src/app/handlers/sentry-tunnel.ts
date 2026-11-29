// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	http,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { checkSentryTunnelRateLimit } from '#app/rate-limit.ts'
import { getRequestIp } from '#worker/audit-log.ts'

/**
 * Same-origin Sentry tunnel for the browser SDK.
 *
 * The first-party CSP pins `connect-src 'self'`, so the browser cannot post
 * envelopes to Sentry ingest directly. The client SDK is configured with
 * `tunnel: '/sentry-tunnel'` and this handler forwards envelopes server-side.
 *
 * Abuse safety: the envelope header's `dsn` must exactly match the Worker's
 * own `SENTRY_DSN`, so this can only ever forward to Kody's Sentry project —
 * it is not an open proxy. A DSN is public though (it ships in the client
 * bundle), so it authorizes nothing: the route is unauthenticated and exempt
 * from cross-origin protection, and the real abuse budget is Sentry ingest
 * quota. Callers are therefore rate limited per address, and bodies are capped
 * because replay payloads are attacker-length-controlled at the HTTP layer.
 */

/** Replay segments are the largest envelopes; 10 MB leaves ample headroom. */
const maxEnvelopeBytes = 10 * 1024 * 1024

type SentryTunnelEnv = {
	SENTRY_DSN?: string
	APP_DB: D1Database
	SENTRY_TUNNEL_RATE_LIMITER?: RateLimit
}

export function buildEnvelopeIngestUrl(dsn: string): string | null {
	const dsnUrl = URL.parse(dsn)
	if (!dsnUrl) return null
	// Self-hosted Sentry may live under a base path:
	// https://key@host/base/123 -> https://host/base/api/123/envelope/
	const segments = dsnUrl.pathname.split('/').filter(Boolean)
	const projectId = segments.pop()
	if (!projectId) return null
	const basePath = segments.length > 0 ? `/${segments.join('/')}` : ''
	return `https://${dsnUrl.host}${basePath}/api/${projectId}/envelope/`
}

export function createSentryTunnelHandler(appEnv: SentryTunnelEnv) {
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				const configuredDsn = appEnv.SENTRY_DSN?.trim()
				if (!configuredDsn) {
					return new Response('Not Found', { status: 404 as const })
				}

				const contentLengthHeader = request.headers.get('content-length')
				const contentLength = Number(contentLengthHeader)
				if (!contentLengthHeader || !Number.isFinite(contentLength)) {
					// Without a declared length there is nothing to check before
					// buffering, so refuse rather than read an unbounded stream.
					return new Response('Length Required', { status: 411 as const })
				}
				if (contentLength > maxEnvelopeBytes) {
					return new Response('Payload Too Large', { status: 413 as const })
				}

				const rateLimit = yield* legacy(
					'sentry-tunnel.createSentryTunnelHandler.checkSentryTunnelRateLimit',
					() =>
						checkSentryTunnelRateLimit(
							appEnv,
							`sentry-tunnel:ip:${getRequestIp(request) ?? 'unknown'}`,
						),
				)
				if (!rateLimit.allowed) {
					return new Response('Too Many Requests', {
						status: 429 as const,
						headers: {
							'Retry-After': String(rateLimit.retryAfterSeconds ?? 60),
						},
					})
				}

				const body = yield* outbound(
					'sentry-tunnel.createSentryTunnelHandler.arrayBuffer',
					() => request.arrayBuffer(),
					{ timeout: 5_000 },
				).pipe(Effect.mapError(outboundCause))
				if (body.byteLength > maxEnvelopeBytes) {
					return new Response('Payload Too Large', { status: 413 as const })
				}

				// The envelope header is the first newline-delimited JSON line.
				const headerEnd = new Uint8Array(body).indexOf(0x0a)
				const headerText = new TextDecoder().decode(
					headerEnd === -1 ? body : body.slice(0, headerEnd),
				)
				let envelopeDsn: unknown
				const outcome1 = yield* Effect.sync(() => {
					const header = JSON.parse(headerText) as { dsn?: unknown }
					envelopeDsn = header.dsn
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause))
								return yield* Effect.failCause(cause)
							return {
								value: new Response('Malformed envelope', {
									status: 400 as const,
								}),
							}
						}),
					),
				)
				if (outcome1) return outcome1.value
				if (
					typeof envelopeDsn !== 'string' ||
					envelopeDsn.trim() !== configuredDsn
				) {
					return new Response('Forbidden', { status: 403 as const })
				}

				const ingestUrl = buildEnvelopeIngestUrl(configuredDsn)
				if (!ingestUrl) {
					return new Response('Not Found', { status: 404 as const })
				}

				return yield* Effect.gen(function* () {
					const upstream = yield* http(
						'sentry-tunnel.createSentryTunnelHandler.fetch',
						ingestUrl,
						{
							method: 'POST',
							headers: { 'content-type': 'application/x-sentry-envelope' },
							body,
						},
					).pipe(Effect.mapError(outboundCause))
					return new Response(null, { status: upstream.ok ? 200 : 502 })
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause))
								return yield* Effect.failCause(cause)
							const error = Cause.squash(cause)
							console.warn('sentry-tunnel-forward-failed', error)
							return new Response(null, { status: 502 as const })
						}),
					),
				)
			}),
		)
}
