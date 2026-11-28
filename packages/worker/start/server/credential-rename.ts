import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const renameCredential = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			credentialId: z.string().min(1),
			name: z.string().trim().min(1).max(100),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { renameCredentialFromWebsite } =
			await import('#app/credential-rename-mutation.ts')
		const { requireOperationResult } = await import('#app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async ({ env, user }) =>
				requireOperationResult(
					await renameCredentialFromWebsite({
						env,
						user,
						credentialId: data.credentialId,
						name: data.name,
					}),
				),
		)
	})
