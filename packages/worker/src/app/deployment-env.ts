/**
 * Runtime deployment posture detection.
 *
 * Production wrangler env sets `SENTRY_ENVIRONMENT: 'production'`; the preview
 * and e2e-test environments set `'preview'` / `'test'`; `pnpm run dev` sets
 * `WRANGLER_IS_LOCAL_DEV=true`. Anything that should never be reachable in a
 * production deployment (such as developer tooling routes) requires a
 * positive non-production signal.
 */
export type DeploymentEnvLike = {
	WRANGLER_IS_LOCAL_DEV?: string | undefined
	SENTRY_ENVIRONMENT?: string | undefined
}

export function isNonProductionRuntime(env: DeploymentEnvLike): boolean {
	if (env.WRANGLER_IS_LOCAL_DEV === 'true') return true
	const sentryEnv = env.SENTRY_ENVIRONMENT
	return sentryEnv === 'test' || sentryEnv === 'preview'
}

/**
 * Real production only. Local `pnpm run dev` copies production wrangler vars
 * (including `SENTRY_ENVIRONMENT=production`) into
 * `wrangler-local-dev.generated.json` but also sets `WRANGLER_IS_LOCAL_DEV=true`,
 * which `isNonProductionRuntime` treats as non-production so a fresh
 * `.env.example` can boot without Turnstile (#3939).
 */
export function isProductionRuntime(env: DeploymentEnvLike) {
	return env.SENTRY_ENVIRONMENT === 'production' && !isNonProductionRuntime(env)
}
