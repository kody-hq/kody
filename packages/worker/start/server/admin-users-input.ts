import { z } from 'zod'
import { adminUserSortKeys } from '#universal/admin-list-sort.ts'

export const adminUsersReadInput = z.object({
	query: z.string(),
	role: z.string(),
	verification: z.string(),
	status: z.enum(['live', 'deleted']).default('live'),
	pageSize: z.number().int().positive().max(100),
	sort: z
		.object({ id: z.enum(adminUserSortKeys), desc: z.boolean() })
		.optional(),
})
