import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { uploadSpecSchema } from '#universal/file-uploads.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
export const changeFileUpload = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			action: z.enum(['begin', 'finish', 'cancel']),
			spec: uploadSpecSchema,
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ controlFileUpload },
			{ isMcpCallerError },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#app/website-capability.ts'),
			import('#worker/files/service.ts'),
			import('#worker/errors/caller-error.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				try {
					return await controlFileUpload(
						websiteCapabilityContext(context),
						data.spec,
						data.action,
					)
				} catch (error) {
					if (isMcpCallerError(error) && error instanceof Error)
						return { state: 'error' as const, message: error.message }
					throw error
				}
			},
		)
	})
