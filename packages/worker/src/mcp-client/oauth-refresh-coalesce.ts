// effect-edge: fetch wrapper for MCP SDK OAuth refresh coalescing must return Promise<Response>
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'

/**
 * Coalesce concurrent refresh_token POSTs that present the same refresh
 * token. Rotating authorization servers revoke the whole family when a
 * consumed refresh token is reused (RFC 6819 §5.2.2.3). The MCP client calls
 * `auth()` on every 401 with no single-flight, so two in-flight tool calls
 * can POST the same parent refresh token; the loser triggers family
 * revocation and Kody wipes the grant that just succeeded.
 *
 * One HTTP exchange per refresh_token value; concurrent callers share the
 * buffered response (including the rotated refresh token) so both
 * `saveTokens` writes are idempotent. A successful exchange stays shared
 * for {@link mcpOAuthRefreshCoalesceGraceMs} (and through `saveTokens`) so a
 * late 401 that still holds the parent refresh token reuses the first
 * response instead of spending it again. {@link releaseMcpOAuthRefreshCoalesce}
 * clears state on invalidate; do not release on a successful save — the
 * parent-token cache must outlive persistence for concurrent auth() races.
 */

type BufferedRefreshResponse = {
	status: number
	statusText: string
	headers: Headers
	body: ArrayBuffer
}

type RefreshFlightMaps = {
	inFlight: Map<string, Effect.Effect<BufferedRefreshResponse, unknown>>
	completed: Map<
		string,
		{ buffered: BufferedRefreshResponse; expiresAt: number }
	>
}

const refreshFlights = new WeakMap<object, RefreshFlightMaps>()

/** How long a successful refresh response stays shareable after the HTTP round-trip. */
export const mcpOAuthRefreshCoalesceGraceMs = 30_000

function tokenRequestParamsFromBody(body: unknown): URLSearchParams | null {
	if (typeof body === 'string') {
		return new URLSearchParams(body)
	}
	if (body instanceof URLSearchParams) {
		return new URLSearchParams(body)
	}
	if (typeof FormData !== 'undefined' && body instanceof FormData) {
		const params = new URLSearchParams()
		for (const [key, value] of body.entries()) {
			if (typeof value === 'string') params.append(key, value)
		}
		return params
	}
	return null
}

export function isMcpOAuthRefreshTokenGrantBody(body: unknown): boolean {
	const params = tokenRequestParamsFromBody(body)
	return params?.get('grant_type') === 'refresh_token'
}

export function readRefreshTokenFromTokenRequestBody(
	body: unknown,
): string | null {
	const params = tokenRequestParamsFromBody(body)
	const value = params?.get('refresh_token')
	return value && value.trim().length > 0 ? value : null
}

function mapsFor(scope: object): RefreshFlightMaps {
	let maps = refreshFlights.get(scope)
	if (!maps) {
		maps = { inFlight: new Map(), completed: new Map() }
		refreshFlights.set(scope, maps)
	}
	return maps
}

function pruneCompleted(maps: RefreshFlightMaps, now: number) {
	for (const [key, entry] of maps.completed) {
		if (entry.expiresAt <= now) maps.completed.delete(key)
	}
}

/**
 * Drop coalesced refresh state after tokens are persisted (or invalidated).
 * Call from `saveTokens` / `invalidateCredentials` so the next refresh can
 * use the rotated token.
 */
export function releaseMcpOAuthRefreshCoalesce(scope: object) {
	refreshFlights.delete(scope)
}

/**
 * Wrap `fetch` so refresh_token grants for `scope` (typically the OAuth
 * provider instance) share one in-flight POST per refresh_token value.
 */
export function wrapFetchForMcpOAuthRefreshCoalesce(
	scope: object,
	baseFetch: typeof fetch = fetch,
): typeof fetch {
	return (input, init) => {
		const body = init?.body
		if (!isMcpOAuthRefreshTokenGrantBody(body)) {
			return baseFetch(input, init)
		}
		const refreshToken = readRefreshTokenFromTokenRequestBody(body)
		if (!refreshToken) {
			return baseFetch(input, init)
		}

		return runEdge(
			Effect.gen(function* () {
				const maps = mapsFor(scope)
				pruneCompleted(maps, yield* Clock.currentTimeMillis)

				const existing = maps.inFlight.get(refreshToken)
				if (existing != null) {
					return responseFromBuffered(yield* existing)
				}
				const completed = maps.completed.get(refreshToken)
				if (completed) {
					return responseFromBuffered(completed.buffered)
				}

				const flight: Effect.Effect<BufferedRefreshResponse, unknown> =
					yield* Effect.cached(
						Effect.gen(function* () {
							const response = yield* outbound(
								'mcp-client.oauth-refresh-coalesce.fetch',
								() => baseFetch(input, init),
								{ timeout: outboundTimeoutMs.http },
							).pipe(Effect.mapError(outboundCause))
							const bodyBuffer = yield* outbound(
								'mcp-client.oauth-refresh-coalesce.arrayBuffer',
								() => response.arrayBuffer(),
								{ timeout: outboundTimeoutMs.http },
							).pipe(Effect.mapError(outboundCause))
							const buffered = {
								status: response.status,
								statusText: response.statusText,
								headers: new Headers(response.headers),
								body: bodyBuffer,
							}
							// Cache only successful exchanges. 4xx/5xx must not replay for the
							// grace window — saveTokens never runs to release them, and a
							// later 401 needs a fresh token-endpoint attempt.
							if (buffered.status >= 200 && buffered.status < 300) {
								maps.completed.set(refreshToken, {
									buffered,
									expiresAt:
										(yield* Clock.currentTimeMillis) +
										mcpOAuthRefreshCoalesceGraceMs,
								})
							}
							return buffered
						}).pipe(
							Effect.ensuring(
								Effect.sync(() => {
									if (maps.inFlight.get(refreshToken) === flight) {
										maps.inFlight.delete(refreshToken)
									}
								}),
							),
						),
					)
				maps.inFlight.set(refreshToken, flight)
				return responseFromBuffered(yield* flight)
			}),
		)
	}
}

function responseFromBuffered(buffered: BufferedRefreshResponse) {
	return new Response(buffered.body.slice(0), {
		status: buffered.status,
		statusText: buffered.statusText,
		headers: new Headers(buffered.headers),
	})
}
