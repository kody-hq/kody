import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const scope = z.object({ orgSlug: z.string(), packageId: z.string() })
const id = z.string().regex(/^[a-f0-9]{32}$/)
const revision = { id, artifactDigest: z.string().regex(/^[a-f0-9]{64}$/) }
const action = z.discriminatedUnion('operation', [
	z.object({ operation: z.literal('delete'), id }),
	z.object({ operation: z.literal('promote'), ...revision }),
	z.object({ operation: z.literal('create'), ...revision }),
	z.object({ operation: z.literal('revoke'), id, shareId: id }),
])

export const readAppPreviews = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ authorizePackageWrite },
			repo,
			{ packagePreviewOpenUrl },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/authorization/authorize.ts'),
			import('#worker/package-previews/repo.ts'),
			import('#worker/package-previews/origin.ts'),
		])
		return await withWebsiteRead({ scope: data }, async ({ env, user }) => {
			const request = user.request
			if (!request?.membership) throw new Error('Organization not found.')
			const orgId = request.org.id
			await authorizePackageWrite(
				{ env, request },
				{ id: data.packageId, userId: orgId },
			)
			const previews = await repo.listActivePackagePreviews({
				db: env.APP_DB,
				orgId,
				includeFinishing: true,
			})
			return await Promise.all(
				previews
					.filter((row) => row.source_package_id === data.packageId)
					.map(async (row) => ({
						id: row.id,
						target: row.target,
						digest: row.artifact_digest,
						expiresAt: row.expires_at,
						url: packagePreviewOpenUrl(env, row.id),
						status: row.promotion_completed_at
							? ('published' as const)
							: row.promotion_commit
								? ('finish_publishing' as const)
								: row.target === 'prod'
									? row.grant_review_status
									: null,
						shares: await repo.listPackagePreviewShares({
							db: env.APP_DB,
							orgId,
							previewId: row.id,
						}),
					})),
			)
		})
	})

export const changeAppPreview = createServerFn({ method: 'POST' })
	.validator(z.intersection(scope, action))
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ authorizePackageWrite },
			repo,
			{ promotePackagePreview },
			{ managePackagePreviewShare },
			{ ApiError },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/authorization/authorize.ts'),
			import('#worker/package-previews/repo.ts'),
			import('#worker/package-previews/promote.ts'),
			import('#worker/package-previews/shares.ts'),
			import('#worker/open-api/errors.ts'),
		])
		return await withWebsiteMutation({ scope: data }, async ({ env, user }) => {
			const request = user.request
			const row = await repo.getActivePackagePreview({
				db: env.APP_DB,
				id: data.id,
				includeFinishing: data.operation === 'promote',
			})
			if (
				!request?.membership ||
				!row ||
				row.org_id !== request.org.id ||
				row.source_package_id !== data.packageId
			)
				return { error: 'Preview not found.' }
			try {
				switch (data.operation) {
					case 'promote':
						return await promotePackagePreview({ env, request }, data)
					case 'create':
						return await managePackagePreviewShare(
							{ env, request },
							{ ...data, ttlSeconds: 86_400 },
						)
					case 'revoke':
						return await managePackagePreviewShare({ env, request }, data)
					case 'delete':
						await authorizePackageWrite(
							{ env, request },
							{ id: row.source_package_id, userId: row.org_id },
						)
						if (
							!(await repo.revokePackagePreview({
								db: env.APP_DB,
								id: row.id,
								orgId: row.org_id,
							}))
						)
							return { error: 'Preview not found or still finishing publish.' }
						return { revoked: true }
				}
			} catch (error) {
				if (error instanceof ApiError) return { error: error.message }
				throw error
			}
		})
	})
