import * as Effect from 'effect/Effect'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'

export const computeOverageUsageMetrics = [
	'dynamic_worker_day',
	'durable_object_rows_read',
] as const

export type MonthlyComputeUsage = {
	uniqueWorkerDays: number
	durableObjectRowsRead: number
}

function nonNegativeCount(value: number | null | undefined): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
		return 0
	}
	return Math.trunc(value)
}

export const readMonthlyComputeUsage = Effect.fn(
	'compute-overage-usage.readMonthlyComputeUsage',
)(function* (input: {
	db: D1Database
	stableUserId: string
	month: string
}): Effect.fn.Return<MonthlyComputeUsage, unknown> {
	const rows = yield* d1(
		'compute-overage-usage.readMonthlyComputeUsage.all',
		() =>
			input.db
				.prepare(
					`SELECT metric, event_count
			 FROM usage_rollups
			 WHERE user_id = ?
				AND month = ?
				AND metric IN ('dynamic_worker_day', 'durable_object_rows_read')`,
				)
				.bind(input.stableUserId, input.month)
				.all<{ metric: string; event_count: number }>(),
	)
	let uniqueWorkerDays = 0
	let durableObjectRowsRead = 0
	for (const row of rows.results ?? []) {
		const count = nonNegativeCount(row.event_count)
		if (row.metric === 'dynamic_worker_day') uniqueWorkerDays = count
		if (row.metric === 'durable_object_rows_read') {
			durableObjectRowsRead = count
		}
	}
	return { uniqueWorkerDays, durableObjectRowsRead }
})

export function currentUtcMonthKey(now: Date): string {
	return utcMonthKey(now)
}
