import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { credentialFillPlacementViewSchema } from '#universal/credential-fill-placement.ts'
import { temporaryExpiresAtSchema } from '#universal/temporary-change.ts'
import { placementApprovalParts } from '#universal/credential-placement-approval.ts'

export const saveCredentialPlacement = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			credentialId: z.string().min(1),
			placement: credentialFillPlacementViewSchema.nullable(),
			expiresAt: temporaryExpiresAtSchema,
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { setCredentialPlacement } =
			await import('#app/credential-placement-mutation.ts')
		const { requireOperationResult } = await import('#app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async ({ env, user }) =>
				requireOperationResult(
					await setCredentialPlacement({
						env,
						user,
						body: {
							credentialId: data.credentialId,
							placement: data.placement,
							expiresAt: data.expiresAt ?? null,
						},
					}),
				),
		)
	})

export const saveCredentialRequestProfile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			credentialId: z.string().min(1).max(100),
			profile: z.string().max(65000).nullable(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { setCredentialRequestProfile } =
			await import('#app/credential-placement-mutation.ts')
		const { requireOperationResult } = await import('#app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async ({ env, user }) =>
				requireOperationResult(
					await setCredentialRequestProfile({ env, user, ...data }),
				),
		)
	})

export const approveCredentialPlacementRequest = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			names: z.array(z.string().min(1)).min(1).max(20),
			parts: z.array(z.enum(placementApprovalParts)).min(1),
			credentialId: z.string().min(1).max(200).optional(),
			expiresAt: temporaryExpiresAtSchema,
			target: z
				.object({
					scope: z.enum(['user', 'package']),
					storagePackageId: z.string().min(1).max(200).optional(),
				})
				.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { approveCredentialPlacement } =
			await import('#app/credential-placement-approval.ts')
		const { requireOperationResult } = await import('#app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
			async ({ env, user }) =>
				requireOperationResult(
					await approveCredentialPlacement({
						env,
						user,
						names: data.names,
						parts: data.parts,
						credentialId: data.credentialId ?? null,
						expiresAt: data.expiresAt ?? null,
						...(data.target ? { target: data.target } : {}),
					}),
				),
		)
	})
