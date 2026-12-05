import { z } from 'zod'
import { publishCommunityListing } from '#worker/community/service.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	communityListingSummarySchema,
	toCommunityListingSummaryOutput,
} from './shared.ts'

export const communityPublishCapability = defineDomainCapability(
	capabilityDomainNames.community,
	{
		name: 'communityPublish',
		contextRuns: 'deny',
		orgPermission: 'package:publish',
		description:
			'Make default-branch HEAD world-readable and forkable on /community or refresh the listing to published_commit. Prefer packageUpdate changes.visibility: "public" for first listing; subsequent publish/promote advances the pin. Before first listing, review for personal content (package_authoring visibility). Stop, report, suggest generalizing and wait for explicit approval if found. No license, logo or Intent gate. Runtime uses published_commit. Review third-party code before forking.',
		keywords: [
			'community',
			'publish',
			'listing',
			'share',
			'marketplace',
			'package',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			package_id: z
				.string()
				.min(1)
				.describe('Saved package id to publish as a public package.'),
		}),
		outputSchema: communityListingSummarySchema,
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user,
				request: requireMcpRequest(ctx.callerContext),
			})
			const existing = await getSavedPackageById(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				packageId: args.package_id,
			})
			if (existing) {
				await authorizePackageWrite(
					{ env: ctx.env, request: ctx.callerContext.request },
					{
						id: existing.id,
						userId: existing.userId,
						label: existing.name,
					},
					'package:publish',
				)
			}
			const listing = await publishCommunityListing({
				env: ctx.env,
				baseUrl: ctx.callerContext.baseUrl,
				userId: owner.ownerUserId,
				actorUserId: owner.actorUserId,
				packageId: args.package_id,
			})
			return toCommunityListingSummaryOutput(listing, ctx.callerContext.baseUrl)
		},
	},
)
