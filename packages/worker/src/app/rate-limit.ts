import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	checkRateLimit,
	releaseRateLimit,
	type RateLimitConfig,
	type RateLimitResult,
} from '#worker/rate-limit.ts'

export {
	checkRateLimit,
	releaseRateLimit,
	type RateLimitConfig,
	type RateLimitResult,
}

type AuthRateLimitEnv = {
	APP_DB: D1Database
	AUTH_RATE_LIMITER?: RateLimit
}

type SentryTunnelRateLimitEnv = {
	APP_DB: D1Database
	SENTRY_TUNNEL_RATE_LIMITER?: RateLimit
}

export const authRateLimitConfig: RateLimitConfig = {
	maxRequests: 10,
	windowSeconds: 60,
}

/** Public org invite-link join attempts per IP (and per token prefix). */
export const orgInviteJoinRateLimitConfig: RateLimitConfig = {
	maxRequests: 20,
	windowSeconds: 60,
}

/**
 * Guessing a 6-digit TOTP code only works with many attempts, so the second
 * factor gets a far tighter per-account budget than the per-IP auth ingress
 * limit (which a distributed attacker can spread across addresses).
 */
export const twoFactorVerifyRateLimitConfig: RateLimitConfig = {
	maxRequests: 5,
	windowSeconds: 60 * 15,
}

/**
 * A browser tab with session replay enabled posts an envelope every few
 * seconds, so the ceiling has to clear steady replay traffic while still
 * capping a scripted flood from a single address.
 */
export const sentryTunnelRateLimitConfig: RateLimitConfig = {
	maxRequests: 120,
	windowSeconds: 60,
}

/**
 * Uses Cloudflare's per-location rate-limit binding when deployed, keeping a
 * D1 fallback for local development, tests, and self-hosted configs.
 */
const checkBoundRateLimit = Effect.fn('rate-limit.checkBoundRateLimit')(
	function* (
		limiter: RateLimit | undefined,
		db: D1Database,
		key: string,
		config: RateLimitConfig,
	): Effect.fn.Return<RateLimitResult, unknown> {
		if (!limiter) {
			return yield* legacy('rate-limit.checkRateLimit', () =>
				checkRateLimit(db, key, config),
			)
		}
		const result = yield* outbound(
			'rate-limit.checkBoundRateLimit.limit',
			() => limiter.limit({ key }),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
		return result.success
			? { allowed: true, retryAfterSeconds: null }
			: { allowed: false, retryAfterSeconds: config.windowSeconds }
	},
)

export const checkAuthRateLimit = Effect.fn('rate-limit.checkAuthRateLimit')(
	function* (
		env: AuthRateLimitEnv,
		key: string,
	): Effect.fn.Return<RateLimitResult, unknown> {
		return yield* checkBoundRateLimit(
			env.AUTH_RATE_LIMITER,
			env.APP_DB,
			key,
			authRateLimitConfig,
		)
	},
)

export const checkSentryTunnelRateLimit = Effect.fn(
	'rate-limit.checkSentryTunnelRateLimit',
)(function* (
	env: SentryTunnelRateLimitEnv,
	key: string,
): Effect.fn.Return<RateLimitResult, unknown> {
	return yield* checkBoundRateLimit(
		env.SENTRY_TUNNEL_RATE_LIMITER,
		env.APP_DB,
		key,
		sentryTunnelRateLimitConfig,
	)
})
