import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const updateProviderDefault = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			provider: z.string().min(1).max(200),
			credentialId: z.string().min(1).max(200).nullable(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { saveProviderDefault } =
			await import('#worker/credentials/credential-preferences.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async ({ env, user }) => {
				await saveProviderDefault(
					env,
					user.request,
					data.provider,
					data.credentialId,
				)
				return { ok: true }
			},
		)
	})
