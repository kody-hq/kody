import { z } from 'zod'
import { CloudflareRestClient } from '#mcp/cloudflare/cloudflare-rest-client.ts'
import { parseD1PacedSources } from '#worker/dr/d1-paced-backup-sources.ts'
import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'

// A warning level from the December 29 incident, not a D1 quota or proof of
// errors. D1 counts one batch even when it contains several SQL statements.
const warningBatches = 4200
// Slower queries can exhaust the window at lower volume. Look for concurrent
// 503s on just the origin, without summing service-binding hops.
const busyBatches = 3000
const warningResponses = 5
const windowSeconds = 10
const lookbackSeconds = 600
const alert = 'app_db_primary_pressure'

const query = `query AppDbPressure($accountTag: string!, $databaseId: string!, $start: Time!, $end: Time!) {
	viewer {
		accounts(filter: { accountTag: $accountTag }) {
			d1AnalyticsAdaptiveGroups(
				limit: ${lookbackSeconds}
				filter: { databaseId: $databaseId, databaseRole: "primary", datetime_geq: $start, datetime_lt: $end }
			) { count dimensions { datetime } }
			workersInvocationsAdaptive(
				limit: ${lookbackSeconds}
				filter: { scriptName: "kody-production", eventType: "fetch", httpResponseStatus: 503, datetime_geq: $start, datetime_lt: $end }
			) { sum { requests } dimensions { datetime } }
		}
	}
}`

// Date.parse truncates fractions beyond milliseconds. Check the entire
// fractional part before assigning a group to a whole second.
const dimensions = z.object({
	datetime: z.iso
		.datetime()
		.refine((value) => !value.includes('.') || /\.0+Z$/.test(value)),
})
const count = z.number().int().nonnegative()
const analytics = z.object({
	errors: z.array(z.unknown()).length(0).nullish(),
	data: z.object({
		viewer: z.object({
			accounts: z.tuple([
				z.object({
					d1AnalyticsAdaptiveGroups: z
						.array(z.object({ count, dimensions }))
						.max(lookbackSeconds),
					workersInvocationsAdaptive: z
						.array(z.object({ sum: z.object({ requests: count }), dimensions }))
						.max(lookbackSeconds),
				}),
			]),
		}),
	}),
})

/** A missing second adds zero. Reject misaligned, duplicate and out-of-range groups. */
function timeline<T extends { dimensions: { datetime: string } }>(
	rows: Array<T>,
	fromMs: number,
	value: (row: T) => number,
) {
	const seconds: Array<number | undefined> = Array.from({
		length: lookbackSeconds,
	})
	for (const row of rows) {
		const i = (Date.parse(row.dimensions.datetime) - fromMs) / 1000
		if (
			!Number.isInteger(i) ||
			i < 0 ||
			i >= lookbackSeconds ||
			seconds[i] !== undefined
		)
			return null
		seconds[i] = value(row)
	}
	return seconds
}

function pressureWindows(body: unknown, fromMs: number) {
	const parsed = analytics.safeParse(body)
	if (!parsed.success) return null
	const account = parsed.data.data.viewer.accounts[0]
	const batches = timeline(
		account.d1AnalyticsAdaptiveGroups,
		fromMs,
		(row) => row.count,
	)
	const failures = timeline(
		account.workersInvocationsAdaptive,
		fromMs,
		(row) => row.sum.requests,
	)
	if (!batches || !failures) return null
	let peak = { batches: 0, responses: 0, startedAt: fromMs }
	let affected: typeof peak | null = null
	let traffic = 0
	let responses = 0
	for (let i = 0; i < lookbackSeconds; i++) {
		traffic += (batches[i] ?? 0) - (batches[i - windowSeconds] ?? 0)
		responses += (failures[i] ?? 0) - (failures[i - windowSeconds] ?? 0)
		if (i + 1 < windowSeconds) continue
		const startedAt = fromMs + (i + 1 - windowSeconds) * 1000
		if (traffic > peak.batches)
			peak = { batches: traffic, responses, startedAt }
		if (
			traffic >= busyBatches &&
			responses >= warningResponses &&
			(!affected ||
				responses > affected.responses ||
				(responses === affected.responses && traffic > affected.batches))
		) {
			affected = { batches: traffic, responses, startedAt }
		}
	}
	// Point operators to the correlated window, even if the highest throughput
	// came at a different time. Neither signal establishes the cause of a 503.
	const warning = affected ?? (peak.batches >= warningBatches ? peak : null)
	if (!warning) return { peakBatches: peak.batches, warning: null }

	// A tied window may begin with empty seconds before midnight. Anchor the
	// daily card to a contributing second so overlapping checks share its key.
	let first = (warning.startedAt - fromMs) / 1000
	const last = first + windowSeconds - 1
	while (first < last && !batches[first] && !(affected && failures[first]))
		first++
	return {
		peakBatches: peak.batches,
		warning: { ...warning, incidentAt: fromMs + first * 1000 },
	}
}

function pressureQueryFailure() {
	// Transport and parsing errors can contain the raw provider response.
	console.warn('d1-primary-pressure-query-failed')
	return { status: 'skipped', reason: 'query_failed' } as const
}

/**
 * The Worker has Account Analytics read access even when the optional log
 * reader is absent. Reuse the binding-to-ID map only. This never invokes
 * backup code, queries APP_DB for load, or asks for SQL text.
 */
export async function checkD1PrimaryPressure(input: { env: Env; now: Date }) {
	const { env, now } = input
	const accountTag = env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = env.CLOUDFLARE_API_TOKEN?.trim()
	if (!accountTag || !apiToken || !env.DR_D1_PACED_SOURCES) return null
	const endMs = Math.floor(now.getTime() / 1000) * 1000
	const fromMs = endMs - lookbackSeconds * 1000
	let measured: ReturnType<typeof pressureWindows> = null
	try {
		const databaseId = parseD1PacedSources(env.DR_D1_PACED_SOURCES).find(
			(source) => source.binding === 'APP_DB',
		)?.id
		if (!databaseId) return null
		const { status, body } = await new CloudflareRestClient({
			apiToken,
			baseUrl: env.CLOUDFLARE_API_BASE_URL,
		}).rawRequest({
			method: 'POST',
			path: '/client/v4/graphql',
			body: {
				query,
				variables: {
					accountTag,
					databaseId,
					start: new Date(fromMs).toISOString(),
					end: new Date(endMs).toISOString(),
				},
			},
		})
		if (status === 200) measured = pressureWindows(body, fromMs)
	} catch {
		return pressureQueryFailure()
	}
	if (!measured) return pressureQueryFailure()
	const { peakBatches, warning } = measured
	if (!warning) return { status: 'below_threshold', peakBatches }
	if ((await readOpsAlertCooldown(env, alert)) !== null)
		return { status: 'cooldown', peakBatches }
	const instant = new Date(warning.startedAt).toISOString()
	const observed = `${warning.batches} APP_DB primary batches and ${warning.responses} origin 503 responses in ten seconds`
	const status = await dispatchOpsAlert({
		env,
		event: buildOpsAlertEvent({
			alert,
			incident: new Date(warning.incidentAt).toISOString().slice(0, 10),
			title: observed,
			summary: `Primary pressure starting at ${instant}. Check Worker logs before attributing any failures to D1.`,
			threshold: `${warningBatches} primary batches, or ${busyBatches} with at least ${warningResponses} origin 503 responses in the same ten seconds`,
			currentValue: observed,
			firstAction:
				'Check Worker logs for D1 overloads in this window. Compare write volume, query duration and request mix with a quiet window before retrying work.',
			details: {
				peak_primary_batches: peakBatches,
				window_primary_batches: warning.batches,
				window_origin_503s: warning.responses,
				window_start: instant,
				window_ms: windowSeconds * 1000,
			},
			priority: 2,
			now,
		}),
		cooldown: { key: alert, seconds: 3600 },
		source: 'd1-primary-pressure',
	})
	return { status, peakBatches }
}
