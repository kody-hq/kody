import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import {
	readFleetExecuteLastPlatformFailure,
	readFleetExecuteLastSuccess,
} from '#worker/execute-health-heartbeat.ts'
import type { AppEnv } from '#worker/env-schema.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'

/**
 * Component-level health for operators and the public status prober
 * (`packages/status`). Each check is a cheap read against one storage binding.
 * The prober maps product-affecting bindings (`app_db`, `kv`, `assets`) onto
 * public cards; `audit_db` is on this endpoint for operators and is not a
 * public status card. `executeEvidence` reads fleet heartbeats; this handler
 * never runs execute. Results
 * are memoized briefly to reduce repeat probes of the underlying bindings.
 */

const componentCheckTimeoutMs = 5_000
const resultCacheTtlMs = 10_000

/**
 * Transient D1 blips (SQLITE_BUSY, "Network connection lost", "D1 DB is
 * overloaded…", opaque "internal error; reference = …") and hung attempts
 * against a cold/idle binding are retried. A 900ms per-attempt deadline
 * keeps three tries plus backoff inside the 5s check timeout so a single
 * stall cannot burn the whole budget. Sustained unavailability still fails
 * the check.
 */
const d1CheckRetryOptions = {
	maxAttempts: 3,
	attemptTimeoutMs: 900,
} as const

export const healthComponentIds = [
	'app_db',
	'audit_db',
	'kv',
	'assets',
] as const

type HealthComponentId = (typeof healthComponentIds)[number]

type HealthComponentResult = {
	id: HealthComponentId
	ok: boolean
	latencyMs: number
	error?: 'timeout' | 'unavailable' | 'error'
}

type HealthExecuteEvidence = {
	lastSuccessAt: string | null
	lastSuccessIsLive?: true
	lastPlatformFailureAt?: string | null
	lastPlatformFailureKind?: string | null
}

export type HealthComponentsReport = {
	ok: boolean
	commitSha: string | null
	checkedAt: string
	components: Array<HealthComponentResult>
	executeEvidence: HealthExecuteEvidence
}

type HealthComponentsEnv = {
	APP_COMMIT_SHA: AppEnv['APP_COMMIT_SHA']
	APP_DB?: D1Database
	AUDIT_DB?: D1Database
	OAUTH_KV?: KVNamespace
	BUNDLE_ARTIFACTS_KV?: KVNamespace
	COMMUNITY_ASSETS?: R2Bucket
}

async function runComponentCheck(
	id: HealthComponentId,
	check: (() => Promise<unknown>) | null,
): Promise<HealthComponentResult> {
	const startedAt = Date.now()
	if (!check) {
		return { id, ok: false, latencyMs: 0, error: 'unavailable' }
	}
	let timeoutHandle: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<'timeout'>((resolve) => {
		timeoutHandle = setTimeout(
			() => resolve('timeout'),
			componentCheckTimeoutMs,
		)
	})
	try {
		const outcome = await Promise.race([
			check().then(() => 'ok' as const),
			timeout,
		])
		const latencyMs = Date.now() - startedAt
		if (outcome === 'timeout') {
			console.warn('health-component-timeout', JSON.stringify({ id }))
			return { id, ok: false, latencyMs, error: 'timeout' }
		}
		return { id, ok: true, latencyMs }
	} catch (error) {
		const latencyMs = Date.now() - startedAt
		console.warn(
			'health-component-failed',
			JSON.stringify({
				id,
				message: error instanceof Error ? error.message : String(error),
			}),
		)
		return { id, ok: false, latencyMs, error: 'error' }
	} finally {
		clearTimeout(timeoutHandle)
	}
}

export async function collectHealthComponents(
	env: HealthComponentsEnv,
): Promise<HealthComponentsReport> {
	const appDb = env.APP_DB
	const auditDb = env.AUDIT_DB
	const oauthKv = env.OAUTH_KV
	const assets = env.COMMUNITY_ASSETS
	const [components, executeEvidence] = await Promise.all([
		Promise.all([
			runComponentCheck(
				'app_db',
				appDb
					? () =>
							runD1WithRetry(
								() => appDb.prepare('SELECT 1').first(),
								d1CheckRetryOptions,
							)
					: null,
			),
			runComponentCheck(
				'audit_db',
				auditDb
					? () =>
							runD1WithRetry(
								() => auditDb.prepare('SELECT 1').first(),
								d1CheckRetryOptions,
							)
					: null,
			),
			runComponentCheck(
				'kv',
				oauthKv ? () => oauthKv.get('health-component-probe') : null,
			),
			runComponentCheck(
				'assets',
				assets ? () => assets.head('health-component-probe') : null,
			),
		]),
		readExecuteEvidence(env),
	])
	return {
		ok: components.every((component) => component.ok),
		commitSha: env.APP_COMMIT_SHA ?? null,
		checkedAt: new Date().toISOString(),
		components,
		executeEvidence,
	}
}

async function readExecuteEvidence(
	env: HealthComponentsEnv,
): Promise<HealthExecuteEvidence> {
	let timeoutHandle: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<'timeout'>((resolve) => {
		timeoutHandle = setTimeout(
			() => resolve('timeout'),
			componentCheckTimeoutMs,
		)
	})
	try {
		const kv = env.BUNDLE_ARTIFACTS_KV
		if (!kv) return { lastSuccessAt: null }
		const outcome = await Promise.race([
			Promise.all([
				readFleetExecuteLastSuccess({ kv }),
				readFleetExecuteLastPlatformFailure({ kv }).catch((error: unknown) => {
					reportHandledError('read-fleet-execute-last-platform-failure', error)
					return undefined
				}),
			]),
			timeout,
		])
		if (outcome === 'timeout') {
			console.warn('health-execute-evidence-timeout')
			return { lastSuccessAt: null }
		}
		const [success, failure] = outcome
		return {
			lastSuccessAt: success ? new Date(success.at).toISOString() : null,
			...(success?.live === true && { lastSuccessIsLive: true }),
			...(failure !== undefined && {
				lastPlatformFailureAt: failure
					? new Date(failure.at).toISOString()
					: null,
				lastPlatformFailureKind: failure?.kind ?? null,
			}),
		}
	} catch (error) {
		reportHandledError('read-execute-evidence', error)
		return { lastSuccessAt: null }
	} finally {
		clearTimeout(timeoutHandle)
	}
}

export function createHealthComponentsHandler(appEnv: HealthComponentsEnv) {
	// Concurrent requests share one in-flight collection so public traffic at
	// cache expiry cannot fan out into parallel probes of the same bindings.
	const reports = new PromiseLruCache<HealthComponentsReport>({
		ttlMs: resultCacheTtlMs,
		limit: 1,
	})
	return async () => {
		const report = await reports.getOrCreate({
			cacheKey: 'report',
			create: () => collectHealthComponents(appEnv),
		})
		return Response.json(report, {
			status: report.ok ? 200 : 503,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
}

const healthCollectors = new WeakMap<
	object,
	{
		bindings: HealthComponentsEnv
		handle: ReturnType<typeof createHealthComponentsHandler>
	}
>()

export async function handleHealthComponentsRequest(
	env: HealthComponentsEnv,
	request?: Request,
) {
	if (
		request &&
		new URL(request.url).searchParams.get('executeEvidence') === 'fresh'
	) {
		return Response.json(
			{ executeEvidence: await readExecuteEvidence(env) },
			{ headers: { 'Cache-Control': 'no-store' } },
		)
	}
	const bindings = {
		APP_DB: env.APP_DB,
		AUDIT_DB: env.AUDIT_DB,
		OAUTH_KV: env.OAUTH_KV,
		BUNDLE_ARTIFACTS_KV: env.BUNDLE_ARTIFACTS_KV,
		COMMUNITY_ASSETS: env.COMMUNITY_ASSETS,
		APP_COMMIT_SHA: env.APP_COMMIT_SHA,
	}
	// Request instrumentation can replace the env object without changing its bindings.
	const key =
		bindings.APP_DB ??
		bindings.AUDIT_DB ??
		bindings.OAUTH_KV ??
		bindings.BUNDLE_ARTIFACTS_KV ??
		bindings.COMMUNITY_ASSETS
	const cached = key && healthCollectors.get(key)
	if (
		cached &&
		cached.bindings.AUDIT_DB === bindings.AUDIT_DB &&
		cached.bindings.APP_DB === bindings.APP_DB &&
		cached.bindings.OAUTH_KV === bindings.OAUTH_KV &&
		cached.bindings.BUNDLE_ARTIFACTS_KV === bindings.BUNDLE_ARTIFACTS_KV &&
		cached.bindings.COMMUNITY_ASSETS === bindings.COMMUNITY_ASSETS &&
		cached.bindings.APP_COMMIT_SHA === bindings.APP_COMMIT_SHA
	) {
		return cached.handle()
	}
	const handle = createHealthComponentsHandler(bindings)
	if (key) healthCollectors.set(key, { bindings, handle })
	return handle()
}
