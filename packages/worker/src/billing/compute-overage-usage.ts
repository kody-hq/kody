import type { MonthlyComputeUsage } from '#universal/compute-overage.ts'

export type { MonthlyComputeUsage }

function nonNegativeCount(value: number | null | undefined): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
		return 0
	}
	return Math.trunc(value)
}

export async function readMonthlyComputeUsage(input: {
	db: D1Database
	stableUserId: string
	month: string
}): Promise<MonthlyComputeUsage> {
	const rows = await input.db
		.prepare(
			`SELECT metric, event_count, total_cpu_ms
			 FROM usage_rollups
			 WHERE user_id = ?
				AND month = ?
				AND metric IN ('dynamic_worker_day', 'durable_object_rows_read', 'customer_code_cpu_ms')`,
		)
		.bind(input.stableUserId, input.month)
		.all<{ metric: string; event_count: number; total_cpu_ms: number }>()
	const usage: MonthlyComputeUsage = {
		unique_worker_days: 0,
		durable_object_rows_read: 0,
		customer_code_cpu_ms: 0,
	}
	for (const row of rows.results ?? []) {
		if (row.metric === 'dynamic_worker_day') {
			usage.unique_worker_days = nonNegativeCount(row.event_count)
		} else if (row.metric === 'durable_object_rows_read') {
			usage.durable_object_rows_read = nonNegativeCount(row.event_count)
		} else if (row.metric === 'customer_code_cpu_ms') {
			// Only customer isolates. event_count measures tail coverage, and
			// total_cpu_ms on any other metric (including proxy work) is free.
			usage.customer_code_cpu_ms = nonNegativeCount(row.total_cpu_ms)
		}
	}
	return usage
}

export type DebitUsage = Map<string, MonthlyComputeUsage>
export function debitUsageKey(month: string, userId: string) {
	return month + '\n' + userId
}
