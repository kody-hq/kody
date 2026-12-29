import { joinAppUrl } from '#worker/app-base-url.ts'
import { adminInsightsPath } from '#universal/admin-insights-url.ts'
import { dispatchAuthBurstSubscriptionEvent } from './auth-denial-package-subscriptions.ts'
import {
	authDenialBurstTopic,
	buildAuthBurstEvent,
	loginFailureBurstTopic,
	type AuthBurstSourceAggregates,
	type AuthBurstTopic,
	type AuthDenialBurstAggregates,
} from './auth-denial-subscription-event.ts'

/**
 * Hourly MCP auth-denial burst check. Denials are already recorded in
 * `audit_events` and charted on the insights app; this lane fans
 * `auth.denial.burst` when the last hour crosses a threshold so a probe
 * is not only visible in charts.
 */

const authDenialAlertWindowMinutes = 60
const authDenialAlertThreshold = 50
/** Avoid re-paging on the same sustained spike every hour. */
const authDenialAlertCooldownMinutes = 6 * 60
export const authDenialAlertKvKey = 'ops-alert:auth-denial-burst:v1'
export const loginFailureAlertKvKey = 'ops-alert:login-failure-burst:v1'

const watchedAuthDenialActions = [
	'mcp_token_rejected',
	'mcp_capability_denied',
] as const

type AuthDenialAlertEnv = {
	APP_DB: D1Database
	AUDIT_DB: D1Database
	APP_BASE_URL?: string
	BUNDLE_ARTIFACTS_KV?: KVNamespace
}

type AuthBurstRow = {
	action: string
	reason: string | null
	ip_hash: string | null
	email_hash: string | null
	client_id: string | null
	bucket_5m: number | null
	count: number
}

function addCount<Key>(counts: Map<Key, number>, key: Key, count: number) {
	const total = (counts.get(key) ?? 0) + count
	counts.set(key, total)
	return total
}

function aggregateAuthBurst(rows: Array<AuthBurstRow>) {
	const sourceCounts = new Map<string | null, number>()
	const sourceBuckets = new Map<string | null, Map<number | null, number>>()
	const accounts = new Set<string>()
	const clients = new Map<string, number>()
	const reasonsByAction = new Map<string, Map<string | null, number>>()
	const otherReasonCounts = new Map<string | null, number>()
	let unidentified = 0
	let maxOtherReasonCount = 0
	let maxBucketCount = 0
	let maxClientCount = 0
	let count = 0
	for (const row of rows) {
		count += row.count
		addCount(sourceCounts, row.ip_hash, row.count)
		if (row.email_hash !== null) accounts.add(row.email_hash)
		if (row.client_id !== null) {
			maxClientCount = Math.max(
				maxClientCount,
				addCount(clients, row.client_id, row.count),
			)
		}
		let buckets = sourceBuckets.get(row.ip_hash)
		if (!buckets) sourceBuckets.set(row.ip_hash, (buckets = new Map()))
		maxBucketCount = Math.max(
			maxBucketCount,
			addCount(buckets, row.bucket_5m, row.count),
		)

		let reasons = reasonsByAction.get(row.action)
		if (!reasons) reasonsByAction.set(row.action, (reasons = new Map()))
		addCount(reasons, row.reason, row.count)
		if (
			row.reason === 'unidentified_grant' ||
			row.reason?.startsWith('unidentified_grant:')
		) {
			unidentified += row.count
		} else {
			maxOtherReasonCount = Math.max(
				maxOtherReasonCount,
				addCount(otherReasonCounts, row.reason, row.count),
			)
		}
	}
	const topReasons = Array.from(reasonsByAction, ([action, reasons]) =>
		Array.from(reasons, ([reason, count]) => ({ action, reason, count })),
	)
		.flat()
		.sort(
			(a, b) =>
				b.count - a.count ||
				a.action.localeCompare(b.action) ||
				(a.reason ?? '').localeCompare(b.reason ?? ''),
		)
		.slice(0, 5)
	const rankedSources = Array.from(sourceCounts.values()).sort((a, b) => b - a)
	const maxSourceCount = rankedSources[0] ?? 0
	const distinctSources = sourceCounts.size - Number(sourceCounts.has(null))
	const sources: AuthBurstSourceAggregates = {
		distinct_sources: distinctSources,
		distinct_accounts: accounts.size,
		max_source_count: maxSourceCount,
		top3_source_share: count
			? rankedSources.slice(0, 3).reduce((sum, n) => sum + n, 0) / count
			: 0,
	}
	const denials: AuthDenialBurstAggregates = {
		...sources,
		distinct_clients: clients.size,
		reasons: topReasons,
		top_reason: topReasons[0]?.reason ?? null,
		single_hit_sources: Array.from(sourceCounts).filter(
			([source, n]) => source !== null && n <= 2,
		).length,
		null_ip_count: sourceCounts.get(null) ?? 0,
		pattern:
			maxSourceCount * 2 >= count
				? 'one_source'
				: distinctSources * 2 >= count
					? 'many_one_offs'
					: 'few_repeating',
	}
	const quiet =
		count < 200 &&
		unidentified * 10 >= count * 9 &&
		maxOtherReasonCount < 10 &&
		maxSourceCount <= 10 &&
		maxBucketCount <= 5 &&
		maxClientCount <= 10
	return { count, sources, denials, quiet }
}

export function shouldRunAuthDenialAlertCron(now: Date) {
	// Same hourly gate as retention / usage aggregation (minute 0).
	return now.getUTCMinutes() === 0
}

export type AuthDenialAlertResult =
	| { status: 'below_threshold'; count: number }
	| { status: 'quieted'; count: number }
	| { status: 'cooldown'; count: number }
	| { status: 'notified'; count: number }
	| { status: 'skipped'; reason: 'notify_failed' }

type AuthBurstAlertInput = {
	env: AuthDenialAlertEnv
	now?: Date
	threshold?: number
	windowMinutes?: number
	cooldownMinutes?: number
}

export function checkAuthDenialBurstAndNotify(input: AuthBurstAlertInput) {
	return checkAuthBurstAndNotify(input, authDenialBurstTopic)
}

export function checkLoginFailureBurstAndNotify(input: AuthBurstAlertInput) {
	return checkAuthBurstAndNotify(input, loginFailureBurstTopic)
}

async function checkAuthBurstAndNotify(
	input: AuthBurstAlertInput,
	topic: AuthBurstTopic,
): Promise<AuthDenialAlertResult> {
	const isMcp = topic === authDenialBurstTopic
	const actions = isMcp ? watchedAuthDenialActions : ['login']
	const cooldownKey = isMcp ? authDenialAlertKvKey : loginFailureAlertKvKey
	const now = input.now ?? new Date()
	const threshold = input.threshold ?? authDenialAlertThreshold
	const windowMinutes = input.windowMinutes ?? authDenialAlertWindowMinutes
	const cooldownMinutes =
		input.cooldownMinutes ?? authDenialAlertCooldownMinutes

	const windowStart = new Date(
		now.getTime() - windowMinutes * 60_000,
	).toISOString()
	const actionPlaceholders = actions.map(() => '?').join(', ')
	const { results } = await input.env.AUDIT_DB.prepare(
		`SELECT action, reason, ip_hash, email_hash, client_id,
			CAST(unixepoch(timestamp) / 300 AS INTEGER) AS bucket_5m,
			COUNT(*) AS count
		 FROM audit_events
		 WHERE category = 'auth'
			 AND result = 'failure'
			 AND action IN (${actionPlaceholders})
			 AND timestamp >= ?
		 GROUP BY action, reason, ip_hash, email_hash, client_id, bucket_5m`,
	)
		.bind(...actions, windowStart)
		.all<AuthBurstRow>()
	const { count, sources, denials, quiet } = aggregateAuthBurst(results)
	if (count < threshold) {
		return { status: 'below_threshold', count }
	}

	if (isMcp && count > 0 && quiet) {
		console.warn('auth-denial-burst-quieted', { count, threshold, ...denials })
		return { status: 'quieted', count }
	}

	if (input.env.BUNDLE_ARTIFACTS_KV) {
		const lastSentRaw = await input.env.BUNDLE_ARTIFACTS_KV.get(cooldownKey)
		const lastSentMs = lastSentRaw ? Number(lastSentRaw) : NaN
		if (
			Number.isFinite(lastSentMs) &&
			now.getTime() - lastSentMs < cooldownMinutes * 60_000
		) {
			return { status: 'cooldown', count }
		}
	}

	try {
		const eventInput = {
			count,
			threshold,
			windowMinutes,
			insightsUrl: joinAppUrl({ env: input.env, path: adminInsightsPath }),
			observedAt: now.toISOString(),
		}
		await dispatchAuthBurstSubscriptionEvent({
			env: input.env as Pick<
				Env,
				'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'
			>,
			event: isMcp
				? { ...buildAuthBurstEvent({ ...eventInput, topic }), ...denials }
				: { ...buildAuthBurstEvent({ ...eventInput, topic }), ...sources },
		})
	} catch (error) {
		console.warn(
			isMcp
				? 'auth-denial-alert-notification-failed'
				: 'login-failure-alert-notification-failed',
			error,
		)
		return { status: 'skipped', reason: 'notify_failed' }
	}

	if (input.env.BUNDLE_ARTIFACTS_KV) {
		await input.env.BUNDLE_ARTIFACTS_KV.put(
			cooldownKey,
			String(now.getTime()),
			{
				// Keep the cooldown marker a bit longer than the cooldown window.
				expirationTtl: (cooldownMinutes + 60) * 60,
			},
		)
	}

	console.warn(
		isMcp ? 'auth-denial-burst-alerted' : 'login-failure-burst-alerted',
		{
			count,
			threshold,
		},
	)

	return { status: 'notified', count }
}
