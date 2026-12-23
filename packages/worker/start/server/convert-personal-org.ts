import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
export const convertPersonalOrganization = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			newHandle: z.string().trim().min(1),
			expectedHandle: z.string().trim().min(1).optional(),
			confirmation: z.string().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ convertPersonalOrg, ConvertPersonalOrgError },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/orgs/convert-personal-org.ts'),
		])
		return withWebsiteMutation({}, async ({ env, user }) => {
			if (
				data.expectedHandle !== undefined &&
				data.expectedHandle.toLowerCase() !== user.username.trim().toLowerCase()
			)
				return {
					ok: false as const,
					error:
						'Your personal organization handle has already changed. Refresh the page and try again.',
					code: 'stale_handle' as const,
				}
			try {
				const result = await convertPersonalOrg({
					env,
					personId: user.mcpUser.userId,
					newHandle: data.newHandle,
				})
				return {
					ok: true as const,
					convertedSlug: result.convertedSlug,
					newUsername: result.newUsername,
					followUpFailures: result.followUpFailures,
				}
			} catch (error) {
				if (error instanceof ConvertPersonalOrgError)
					return { ok: false as const, error: error.message, code: error.code }
				throw error
			}
		})
	})
