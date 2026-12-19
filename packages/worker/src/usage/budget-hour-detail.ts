/**
 * Only interleaved subjects in an hour crossing a funding boundary need
 * event order. A second sample may refine the order, never the units.
 */
import {
	budgetHour,
	type BudgetSpendAttributionDailyUnit as Unit,
} from '#universal/budget-spend-attribution.ts'
import { normalizeCreditAttributionAutomationSource } from '#universal/credit-attribution.ts'
import type { CreditDebitMeter } from '#universal/credits.ts'
import {
	attributionUnitsSql,
	budgetMeterEventSql,
	queryAnalyticsEngineSql,
	resolveUsageEventsDataset,
	type UsageAggregationEnv,
} from './aggregate-rollups.ts'

// Bound a response to a few MB. An incomplete result cannot replace spend.
const maxDetailRows = 10_000

export function buildBudgetHourDetailQuery(input: {
	dataset: string
	orgId: string
	hours: ReadonlySet<string>
	meter: CreditDebitMeter
}) {
	if (!/^[A-Za-z0-9:._-]{1,128}$/.test(input.orgId)) return null
	const hours = [...input.hours].sort()
	if (!hours.length || hours.length > 31 * 24) return null
	const seconds = hours.map((hour) => Date.parse(hour + ':00:00Z') / 1000)
	if (!seconds.every(Number.isSafeInteger)) return null
	const date = (n: number) =>
		new Date(n * 1000).toISOString().slice(0, 19).replace('T', ' ')
	return `
SELECT
	toUnixTimestamp(timestamp) AS observed_second,
	blob5 AS recorded_at,
	blob10 AS actor_user_id,
	blob11 AS automation_source,
	${attributionUnitsSql} AS units
FROM ${input.dataset}
WHERE timestamp >= toDateTime('${date(seconds[0]!)}')
	AND timestamp < toDateTime('${date(seconds.at(-1)! + 3600)}')
	AND toUnixTimestamp(toStartOfHour(timestamp)) IN (${seconds.join(', ')})
	AND blob1 = '${input.orgId}' AND (${budgetMeterEventSql(input.meter)})
GROUP BY observed_second, recorded_at, actor_user_id, automation_source
ORDER BY observed_second, recorded_at
LIMIT ${maxDetailRows + 1}
FORMAT JSON
`.trim()
}

type DetailRow = {
	observed_second: number | string
	recorded_at: string
	actor_user_id: string
	automation_source: string
	units: number | string
}

function key(row: Unit) {
	return JSON.stringify([
		budgetHour(row),
		row.actorUserId,
		row.automationSource,
	])
}

export async function refineBudgetHours(input: {
	env: Partial<UsageAggregationEnv>
	orgId: string
	dailyUnits: ReadonlyArray<Unit>
	meter: CreditDebitMeter
	hours: ReadonlySet<string>
}) {
	const accountId = input.env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = input.env.CLOUDFLARE_API_TOKEN?.trim()
	if (!accountId || !apiToken) return null
	const query = buildBudgetHourDetailQuery({
		...input,
		dataset: resolveUsageEventsDataset(input.env),
	})
	if (!query) return null
	const rows = await queryAnalyticsEngineSql<DetailRow>({
		accountId,
		apiToken,
		baseUrl:
			input.env.CLOUDFLARE_API_BASE_URL?.trim() || 'https://api.cloudflare.com',
		query,
	})
	if (rows.length > maxDetailRows) return null

	const remaining = new Map<
		string,
		{
			units: number
			firstMs: number
			lastMs: number
			sawFirst: boolean
			sawLast: boolean
		}
	>()
	const result: Array<Unit> = []
	for (const row of input.dailyUnits) {
		if (row.meter !== input.meter) continue
		if (!input.hours.has(budgetHour(row))) {
			result.push(row)
			continue
		}
		const id = key(row)
		const prior = remaining.get(id)
		remaining.set(id, {
			units: (prior?.units ?? 0) + row.units,
			firstMs: Math.min(prior?.firstMs ?? Infinity, row.firstMs ?? -Infinity),
			lastMs: Math.max(prior?.lastMs ?? -Infinity, row.lastMs ?? Infinity),
			sawFirst: false,
			sawLast: false,
		})
	}
	// Match each subject in each affected hour, even when the org's
	// grand total happens to agree. Never mix in a newer subject.
	const cumulative = new Map<string, number>()
	for (const row of rows) {
		const observed = Number(row.observed_second) * 1000
		const recorded = Date.parse(row.recorded_at)
		const date = new Date(observed)
		const precise = recorded >= observed && recorded < observed + 1000
		const automationSource =
			normalizeCreditAttributionAutomationSource(row.automation_source) ?? ''
		const detail: Unit = {
			day: date.toISOString().slice(0, 10),
			hour: date.getUTCHours(),
			firstMs: precise ? recorded : observed,
			lastMs: precise ? recorded : observed + 999,
			actorUserId: automationSource
				? ''
				: row.actor_user_id?.trim() || input.orgId,
			automationSource,
			meter: input.meter,
			units: 0,
		}
		const id = key(detail)
		const prior = cumulative.get(id) ?? 0
		const units = Number(row.units)
		if (!Number.isFinite(units) || units < 0) return null
		const next = prior + units
		cumulative.set(id, next)
		detail.units = Math.round(next) - Math.round(prior)
		const left = remaining.get(id)
		// A resample can preserve units while moving a subject across the
		// funding boundary. Zero-CPU events count toward both time bounds.
		if (left) {
			if (observed < left.firstMs || observed + 999 > left.lastMs) return null
			if (observed === left.firstMs) left.sawFirst = true
			if (observed + 999 === left.lastMs) left.sawLast = true
		}
		if (!detail.units) continue
		if (!left || detail.units > left.units) return null
		left.units -= detail.units
		result.push(detail)
	}
	return [...remaining.values()].every(
		(row) => row.units === 0 && row.sawFirst && row.sawLast,
	)
		? result
		: null
}
