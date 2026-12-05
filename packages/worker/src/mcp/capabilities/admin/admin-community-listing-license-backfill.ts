import { z } from 'zod'
import {
	backfillCommunityListingLicenses,
	communityListingLicenseBackfillLimitDefault,
	communityListingLicenseBackfillLimitMax,
} from '#worker/community/listing-license-backfill.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const outcomeSchema = z.object({
	listing_id: z.string(),
	name: z.string(),
	pinned_commit: z.string(),
	outcome: z.enum([
		'would_update',
		'updated',
		'no_license',
		'republished',
		'failed',
	]),
	license: z.string().nullable(),
	error: z.string().nullable(),
})

export const adminCommunityListingLicenseBackfillCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		name: 'adminCommunityListingLicenseBackfill',
		contextRuns: 'deny',
		description:
			"Admin-only backfill for active community listings whose license is empty: reads the license each package declares (package.json license, else a root LICENSE file) at the listing's pinned commit and writes only the listing license. apply defaults to false (preview). One page per call; resume with next_cursor until it is null. Audited.",
		keywords: ['admin', 'community', 'listing', 'license', 'backfill'],
		inputSchema: z.object({
			apply: z
				.boolean()
				.optional()
				.describe(
					'When true, write the detected licenses. Defaults to false (preview only).',
				),
			cursor: z
				.string()
				.min(1)
				.optional()
				.describe('Resume after this listing id from a prior next_cursor.'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(communityListingLicenseBackfillLimitMax)
				.optional()
				.describe(
					`Listings to inspect this call (default ${communityListingLicenseBackfillLimitDefault}, max ${communityListingLicenseBackfillLimitMax}).`,
				),
		}),
		outputSchema: z.object({
			applied: z.boolean(),
			next_cursor: z.string().nullable(),
			outcomes: z.array(outcomeSchema),
		}),
		async handler(args, ctx) {
			const apply = args.apply === true
			return auditAdminCapabilityInvocation(
				ctx,
				'adminCommunityListingLicenseBackfill',
				async () => {
					const result = await backfillCommunityListingLicenses({
						env: ctx.env,
						baseUrl: ctx.callerContext.baseUrl,
						apply,
						afterId: args.cursor ?? null,
						limit: args.limit,
					})
					return {
						applied: result.applied,
						next_cursor: result.nextCursor,
						outcomes: result.outcomes.map((entry) => ({
							listing_id: entry.listingId,
							name: entry.name,
							pinned_commit: entry.pinnedCommit,
							outcome: entry.outcome,
							license: 'license' in entry ? entry.license : null,
							error: 'error' in entry ? entry.error : null,
						})),
					}
				},
				{
					successReason: (result) =>
						`applied=${result.applied ? 1 : 0};listings=${result.outcomes.length};updated=${result.outcomes.filter((entry) => entry.outcome === 'updated' || entry.outcome === 'would_update').length}`,
				},
			)
		},
	})
