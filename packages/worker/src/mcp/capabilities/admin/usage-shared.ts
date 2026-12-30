import { z } from 'zod'
import { isUnlimitedLimit } from '#universal/plans.ts'
import type { AdminUsageEntitlementConsumption } from '#universal/loader-data.ts'

export const adminCreditBalancesSchema = z
	.object({
		allowanceCents: z.number(),
		usedCents: z
			.number()
			.describe(
				'Current month usage in cents, including fractional cents and usage beyond the allowance.',
			),
		remainingCents: z.number(),
		prepaidMicroUsd: z.number(),
	})
	.nullable()

export function visibleConsumption(item: AdminUsageEntitlementConsumption) {
	return { ...item, limit: isUnlimitedLimit(item.limit) ? null : item.limit }
}
