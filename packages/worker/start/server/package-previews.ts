import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { setResponseHeader } from '@tanstack/react-start/server'
import { packagePreviewIdPattern } from '@kody-internal/shared/package-app-host-label.ts'
import { routes } from '#universal/routes.ts'
import { z } from 'zod'

const target = z.object({ username: z.string(), kodyId: z.string() })

export const loadPackagePreviews = createServerFn({ method: 'GET' })
	.validator(target)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead, WebsiteAuthenticationError },
			{ loadPackagePage, packagePageIsPrivate },
			{ callCapabilityAsWebsite },
			{ packagePreviewListCapability },
			{ fullStackPreviewsUnavailable, isStaticPreviewSource },
			{ loadServingPackageSourceBySourceId },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/package-page.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/mcp/capabilities/packages/previews.ts'),
			import('../../src/package-previews/static-source.ts'),
			import('../../src/package-registry/source.ts'),
		])
		setResponseHeader('X-Robots-Tag', 'noindex, nofollow')
		const href = routes.communityPackagePreviews.href(data)
		try {
			return await withWebsiteRead({}, async (context) => {
				const page = await loadPackagePage({
					...context,
					...data,
					view: 'tab',
					includeOpenMergeRequestCount: true,
				})
				if (page.kind === 'redirect')
					throw redirect({ href: `${page.to}/previews`, statusCode: 302 })
				if (page.kind !== 'page' || !page.viewerCanManagePreviews)
					throw notFound()
				const { loadOrgBindingForSlug } = await import('../../src/orgs/repo.ts')
				const orgBinding = await loadOrgBindingForSlug(
					context.env.APP_DB,
					context.user.mcpUser.userId,
					page.username,
				)
				if (!orgBinding) throw notFound()
				const sourceId = page.ownerPackage?.sourceId
				if (!sourceId) throw notFound()
				const eligible = isStaticPreviewSource(
					await loadServingPackageSourceBySourceId({
						env: context.env,
						baseUrl: new URL(context.request.url).origin,
						userId: orgBinding.org.id,
						sourceId,
					}),
				)
				const { previews } = eligible
					? await callCapabilityAsWebsite(
							{ ...context, orgBinding },
							packagePreviewListCapability,
							{ from: page.kodyId },
						)
					: { previews: [] }
				return {
					username: page.username,
					kodyId: page.kodyId,
					isPrivate: packagePageIsPrivate(page),
					isListed: page.ownerPackage?.hasCommunityListing === true,
					viewerIsOwner: page.viewerIsOwner,
					viewerCanManage: page.viewerCanManage,
					viewerCanManagePreviews: page.viewerCanManagePreviews,
					viewerCanSeeConnectedPeople: page.viewerCanSeeConnectedPeople,
					viewerCanManageAccess: page.viewerCanManageAccess,
					openMergeRequestCount: page.openMergeRequestCount,
					description: page.ownerPackage?.description,
					ownerProfilePublic: page.ownerProfilePublic,
					listingId: page.listing?.listing?.id ?? null,
					defaultBranch: page.listing?.listing?.defaultBranch ?? null,
					unavailableReason: eligible ? null : fullStackPreviewsUnavailable,
					previews,
				}
			})
		} catch (error) {
			if (error instanceof WebsiteAuthenticationError)
				throw redirect({
					href: `/login?redirectTo=${encodeURIComponent(href)}`,
				})
			throw error
		}
	})

export const managePackagePreview = createServerFn({ method: 'POST' })
	.validator(
		target.pick({ username: true }).extend({
			action: z.enum(['share', 'promote', 'delete']),
			previewId: z.string().regex(packagePreviewIdPattern),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ callCapabilityAsWebsite },
			{
				packagePreviewShareCapability,
				packagePreviewPromoteCapability,
				packagePreviewDeleteCapability,
			},
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/mcp/capabilities/packages/previews.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.username, requireMembership: false } },
			async (context) => {
				const args = { preview_id: data.previewId }
				if (data.action === 'share')
					return {
						kind: 'share' as const,
						...(await callCapabilityAsWebsite(
							context,
							packagePreviewShareCapability,
							args,
						)),
					}
				if (data.action === 'promote')
					return {
						kind: 'promote' as const,
						...(await callCapabilityAsWebsite(
							context,
							packagePreviewPromoteCapability,
							args,
						)),
					}
				return {
					kind: 'delete' as const,
					...(await callCapabilityAsWebsite(
						context,
						packagePreviewDeleteCapability,
						args,
					)),
				}
			},
		)
	})
