import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { capabilityProxyCpuBudgetEnforceFlagKey } from '#universal/feature-flags/registry.ts'
import {
	defaultCapabilityProxyCpuBudgetLimitMs,
	defaultCapabilityProxyCpuBudgetWindowMs,
	type CapabilityProxyCpuCheck,
} from '#worker/entitlements/capability-proxy-cpu-window.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { isFeatureEnabledForAnonymousOrg } from '#worker/feature-flags/service.ts'

export const capabilityProxyCpuBudgetLimitMs =
	defaultCapabilityProxyCpuBudgetLimitMs
export const capabilityProxyCpuBudgetWindowMs =
	defaultCapabilityProxyCpuBudgetWindowMs
export const capabilityProxyCpuBudgetCooldownMs = 10_000
export const capabilityProxyCpuBudgetErrorCode = 'org_cpu_budget_exceeded'

const breakerKeyPrefix = 'capability-proxy-cpu-budget:v1'
const breakerEntryTtlSeconds = 300
const isolateStateTtlMs = 5_000
const flagCacheTtlMs = 30_000
const maxIsolateCacheEntries = 2_000

export type CapabilityProxyCpuBudgetRoute =
	| 'capability_proxy_call'
	| 'app_fetch'
	| 'org_host'

type CapabilityProxyCpuBudgetDenyEntry = {
	retryAt: number
	cpuMsInWindow: number
	openedAt: number
}

function formatOrgCpuBudgetExceededMessage(retryAfterSeconds: number): string {
	const safeSeconds = Math.max(1, Math.ceil(retryAfterSeconds))
	const unit = safeSeconds === 1 ? 'second' : 'seconds'
	return `This organization's capability proxy CPU budget (5 CPU-seconds per minute) was temporarily exceeded. Retry after ${safeSeconds} ${unit}.`
}

export class OrgCpuBudgetExceededError extends Error {
	readonly code = capabilityProxyCpuBudgetErrorCode
	readonly retryAfterSeconds: number
	readonly cpuMsInWindow: number
	readonly limitMs: number

	constructor(input: {
		retryAfterSeconds: number
		cpuMsInWindow: number
		limitMs?: number
	}) {
		const retryAfterSeconds = Math.max(1, Math.ceil(input.retryAfterSeconds))
		super(formatOrgCpuBudgetExceededMessage(retryAfterSeconds))
		this.name = 'OrgCpuBudgetExceededError'
		this.retryAfterSeconds = retryAfterSeconds
		this.cpuMsInWindow = Math.round(input.cpuMsInWindow)
		this.limitMs = input.limitMs ?? capabilityProxyCpuBudgetLimitMs
	}
}

type CachedBreakerState = {
	entry: CapabilityProxyCpuBudgetDenyEntry | null
	expiresAt: number
}

type CachedFlagState = {
	enforce: boolean
	expiresAt: number
}

const isolateState = new Map<string, CachedBreakerState>()
const inFlightProbes = new Set<string>()
const inFlightKvWrites = new Set<string>()
const isolateFlagCache = new Map<string, CachedFlagState>()
const lastKvWriteRetryAt = new Map<string, number>()

export function capabilityProxyCpuBudgetKey(orgId: string): string {
	return `${breakerKeyPrefix}:${orgId}`
}

/** Test-only reset for isolate-scoped caches. */
export function resetCapabilityProxyCpuBudgetIsolateState(): void {
	isolateState.clear()
	inFlightProbes.clear()
	inFlightKvWrites.clear()
	isolateFlagCache.clear()
	lastKvWriteRetryAt.clear()
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
	if (map.size >= maxIsolateCacheEntries && !map.has(key)) {
		const oldest = map.keys().next().value
		if (oldest !== undefined) map.delete(oldest)
	}
	map.set(key, value)
}

function parseDenyEntry(
	raw: unknown,
): CapabilityProxyCpuBudgetDenyEntry | null {
	if (!raw || typeof raw !== 'object') return null
	const record = raw as Record<string, unknown>
	if (
		typeof record.retryAt !== 'number' ||
		!Number.isFinite(record.retryAt) ||
		typeof record.cpuMsInWindow !== 'number' ||
		!Number.isFinite(record.cpuMsInWindow)
	) {
		return null
	}
	return {
		retryAt: record.retryAt,
		cpuMsInWindow: record.cpuMsInWindow,
		openedAt:
			typeof record.openedAt === 'number' && Number.isFinite(record.openedAt)
				? record.openedAt
				: record.retryAt,
	}
}

type BreakerEnv = {
	BUNDLE_ARTIFACTS_KV?: KVNamespace
	USER_METER?: Env['USER_METER']
	APP_DB?: D1Database
	CAPABILITY_PROXY_CPU_BUDGET_MODE?: string
}

/** Check before requesting the org's reservation and again after the meter RPC. */
export function canWriteCapabilityProxyCpuBudgetCache(
	orgId: string,
	now: number,
): boolean {
	const retryAt = lastKvWriteRetryAt.get(orgId)
	return (
		(retryAt === undefined || now >= retryAt) && !inFlightKvWrites.has(orgId)
	)
}

function checkCpuBudget(
	input: { env: Pick<BreakerEnv, 'USER_METER'>; orgId: string },
	nowMs: number,
	cacheRecovery: CapabilityProxyCpuCheck['cacheRecovery'],
) {
	return withDeadline(
		{
			label: 'UserMeter.checkCapabilityProxyCpuBudget',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			userMeterRpc({
				env: input.env,
				userId: input.orgId as OwnerId,
			}).checkCapabilityProxyCpuBudget({
				nowMs,
				limitMs: capabilityProxyCpuBudgetLimitMs,
				windowMs: capabilityProxyCpuBudgetWindowMs,
				cacheRecovery,
			}),
	)
}

/**
 * Open (or refresh) the per-org KV deny entry after `UserMeter` reports the
 * rolling 60s CPU window exceeded 5 CPU-seconds. Fail-open on KV errors.
 */
export async function openCapabilityProxyCpuBudgetBreaker(input: {
	env: Pick<BreakerEnv, 'BUNDLE_ARTIFACTS_KV' | 'USER_METER'>
	cacheWriteId?: string
	orgId: string
	cpuMsInWindow: number
	retryAfterMs: number
	now?: number
}): Promise<boolean> {
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!kv || !input.orgId) return false
	const now = input.now ?? Date.now()
	if (!canWriteCapabilityProxyCpuBudgetCache(input.orgId, now)) return false

	const cooldownMs = Math.min(
		capabilityProxyCpuBudgetCooldownMs,
		Math.max(1_000, Math.round(input.retryAfterMs)),
	)
	const entry: CapabilityProxyCpuBudgetDenyEntry = {
		retryAt: now + cooldownMs,
		cpuMsInWindow: Math.round(input.cpuMsInWindow),
		openedAt: now,
	}

	inFlightKvWrites.add(input.orgId)
	try {
		await kv.put(
			capabilityProxyCpuBudgetKey(input.orgId),
			JSON.stringify(entry),
			{ expirationTtl: breakerEntryTtlSeconds },
		)
		setBounded(lastKvWriteRetryAt, input.orgId, entry.retryAt)
		setBounded(isolateState, input.orgId, {
			entry,
			expiresAt: now + Math.min(isolateStateTtlMs, cooldownMs),
		})
	} catch (error) {
		console.warn('capability-proxy-cpu-budget-write-failed', {
			orgId: input.orgId,
			error: error instanceof Error ? error.message : String(error),
		})
		return false
	} finally {
		inFlightKvWrites.delete(input.orgId)
	}
	if (input.cacheWriteId) {
		// Only a successful put can retire a pending recovery. Losing this
		// confirmation can cause one extra refresh after the cooldown.
		try {
			await checkCpuBudget(input, now, { written: input.cacheWriteId })
		} catch (error) {
			console.warn('capability-proxy-cpu-budget-probe-failed', {
				orgId: input.orgId,
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}
	return true
}

async function shouldEnforceCapabilityProxyCpuBudget(input: {
	env: Pick<BreakerEnv, 'APP_DB' | 'CAPABILITY_PROXY_CPU_BUDGET_MODE'>
	orgId: string
	now: number
}): Promise<boolean> {
	const envOverride = input.env.CAPABILITY_PROXY_CPU_BUDGET_MODE?.trim()
	if (envOverride === 'enforce') return true
	if (envOverride === 'shadow') return false

	const cached = isolateFlagCache.get(input.orgId)
	if (cached && input.now < cached.expiresAt) {
		return cached.enforce
	}
	if (!input.env.APP_DB) {
		return false
	}
	try {
		const enforce = await isFeatureEnabledForAnonymousOrg(
			input.env.APP_DB,
			capabilityProxyCpuBudgetEnforceFlagKey,
			input.orgId,
		)
		setBounded(isolateFlagCache, input.orgId, {
			enforce,
			expiresAt: input.now + flagCacheTtlMs,
		})
		return enforce
	} catch (error) {
		console.warn('capability-proxy-cpu-budget-flag-read-failed', {
			orgId: input.orgId,
			error: error instanceof Error ? error.message : String(error),
		})
		return false
	}
}

async function readDenyEntry(input: {
	kv: KVNamespace
	orgId: string
	route: CapabilityProxyCpuBudgetRoute
	now: number
}): Promise<CapabilityProxyCpuBudgetDenyEntry | null> {
	const cached = isolateState.get(input.orgId)
	if (cached && input.now < cached.expiresAt) {
		return cached.entry
	}
	try {
		const raw = await input.kv.get(
			capabilityProxyCpuBudgetKey(input.orgId),
			'json',
		)
		const entry = parseDenyEntry(raw)
		setBounded(isolateState, input.orgId, {
			entry,
			expiresAt: input.now + isolateStateTtlMs,
		})
		return entry
	} catch (error) {
		console.warn('capability-proxy-cpu-budget-read-failed', {
			orgId: input.orgId,
			route: input.route,
			error: error instanceof Error ? error.message : String(error),
		})
		return null
	}
}

/**
 * Cheap hot-path gate for `POST /v1/capability-proxy/call` and
 * `POST /v1/apps/fetch`.
 *
 * - Closed (no deny entry): 0 D1 reads, 0 DO RPCs; isolate-cached KV check.
 * - Open (deny entry before `retryAt`): in enforce mode throws
 *   {@link OrgCpuBudgetExceededError} (HTTP 429 + Retry-After); in shadow mode
 *   logs `capability-proxy-cpu-budget-would-limit` and allows.
 * - Half-open (`retryAt` passed): one probe per isolate per org calls
 *   `UserMeter.checkCapabilityProxyCpuBudget`; clears KV on recovery, re-opens
 *   locally if still over budget, and fails open if `UserMeter` is unavailable.
 *   After a recovery delete, a background check can restore a newer crossing.
 */
export async function gateCapabilityProxyCpuBudget(input: {
	env: BreakerEnv
	orgId: string
	route: CapabilityProxyCpuBudgetRoute
	now?: number
	waitUntil?: (work: Promise<unknown>) => void
}): Promise<void> {
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!kv || !input.orgId) return
	const receivedAt = Date.now()
	const now = input.now ?? receivedAt

	const entry = await readDenyEntry({
		kv,
		orgId: input.orgId,
		route: input.route,
		now,
	})
	if (!entry) return

	if (now < entry.retryAt || inFlightProbes.has(input.orgId)) {
		const retryAfterSeconds = Math.max(
			1,
			Math.ceil((entry.retryAt - now) / 1000),
		)
		await handleOverBudgetDecision({
			env: input.env,
			orgId: input.orgId,
			route: input.route,
			state: 'open',
			cpuMsInWindow: entry.cpuMsInWindow,
			retryAfterSeconds,
			now,
		})
		return
	}

	// Half-open probe: one request per isolate verifies the rolling window.
	if (!input.env.USER_METER) {
		console.warn('capability-proxy-cpu-budget-meter-unbound', {
			orgId: input.orgId,
			route: input.route,
		})
		return
	}

	function reportProbeFailure(error: unknown) {
		console.warn('capability-proxy-cpu-budget-probe-failed', {
			orgId: input.orgId,
			route: input.route,
			error: error instanceof Error ? error.message : String(error),
		})
	}
	inFlightProbes.add(input.orgId)
	try {
		const status = await checkCpuBudget(input, now, 'begin')

		if (!status.exceeded) {
			setBounded(isolateState, input.orgId, {
				entry: null,
				expiresAt: now + isolateStateTtlMs,
			})
			lastKvWriteRetryAt.delete(input.orgId)
			let deletedAtMs: number | undefined
			try {
				await kv.delete(capabilityProxyCpuBudgetKey(input.orgId))
				// Compare the actual completion with the meter's receipt clock.
				deletedAtMs = Date.now()
				// A slow delete may also have removed a newer local writer's entry.
				if (lastKvWriteRetryAt.delete(input.orgId)) {
					isolateState.delete(input.orgId)
				}
			} catch (error) {
				console.warn('capability-proxy-cpu-budget-delete-failed', {
					orgId: input.orgId,
					route: input.route,
					error: error instanceof Error ? error.message : String(error),
				})
			}
			const completed = status.cacheRecoveryId
			if (completed) {
				// Report completion immediately and keep the delay off the API path.
				// Advance explicit request times as the background work progresses.
				const windowTime = () => now + (Date.now() - receivedAt)
				const restore = checkCpuBudget(input, windowTime(), {
					completed,
					deletedAtMs,
				}).then(async ({ cacheRefreshAfterMs }) => {
					if (!cacheRefreshAfterMs) return
					await new Promise((resolve) =>
						setTimeout(resolve, cacheRefreshAfterMs),
					)
					const at = windowTime()
					if (!canWriteCapabilityProxyCpuBudgetCache(input.orgId, at)) return
					const current = await checkCpuBudget(input, at, 'refresh')
					if (current.exceeded && current.cacheWriteReserved === true) {
						await openCapabilityProxyCpuBudgetBreaker({
							env: input.env,
							orgId: input.orgId,
							cacheWriteId: current.cacheWriteId,
							cpuMsInWindow: current.cpuMsInWindow,
							retryAfterMs: current.retryAfterMs,
							now: at,
						})
					}
				})
				if (input.waitUntil) input.waitUntil(restore.catch(reportProbeFailure))
				else await restore
			}
			return
		}

		const cooldownMs = Math.min(
			capabilityProxyCpuBudgetCooldownMs,
			Math.max(1_000, Math.round(status.retryAfterMs)),
		)
		const nextEntry: CapabilityProxyCpuBudgetDenyEntry = {
			retryAt: now + cooldownMs,
			cpuMsInWindow: Math.round(status.cpuMsInWindow),
			openedAt: entry.openedAt,
		}
		setBounded(isolateState, input.orgId, {
			entry: nextEntry,
			expiresAt: now + cooldownMs,
		})
		const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000))
		await handleOverBudgetDecision({
			env: input.env,
			orgId: input.orgId,
			route: input.route,
			state: 'half-open',
			cpuMsInWindow: nextEntry.cpuMsInWindow,
			retryAfterSeconds,
			now,
		})
	} catch (error) {
		if (error instanceof OrgCpuBudgetExceededError) {
			throw error
		}
		// Fail open when UserMeter is unavailable or times out.
		reportProbeFailure(error)
	} finally {
		inFlightProbes.delete(input.orgId)
	}
}

async function handleOverBudgetDecision(input: {
	env: Pick<BreakerEnv, 'APP_DB' | 'CAPABILITY_PROXY_CPU_BUDGET_MODE'>
	orgId: string
	route: CapabilityProxyCpuBudgetRoute
	state: 'open' | 'half-open'
	cpuMsInWindow: number
	retryAfterSeconds: number
	now: number
}): Promise<void> {
	const enforce = await shouldEnforceCapabilityProxyCpuBudget({
		env: input.env,
		orgId: input.orgId,
		now: input.now,
	})
	if (!enforce) {
		console.info('capability-proxy-cpu-budget-would-limit', {
			orgId: input.orgId,
			route: input.route,
			state: input.state,
			cpuMsInWindow: input.cpuMsInWindow,
			limitMs: capabilityProxyCpuBudgetLimitMs,
			retryAfterSeconds: input.retryAfterSeconds,
		})
		return
	}
	throw new OrgCpuBudgetExceededError({
		retryAfterSeconds: input.retryAfterSeconds,
		cpuMsInWindow: input.cpuMsInWindow,
		limitMs: capabilityProxyCpuBudgetLimitMs,
	})
}
