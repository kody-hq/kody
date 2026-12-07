import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	credentialNeedsIdentifyMaxLimit,
	identifyCredentialNeedsBackfillVersions,
} from '#worker/credentials/credential-needs-backfill.ts'
import { adminCapabilityAccess } from './admin-shared.ts'

const countSchema = z.number().int().nonnegative()
const savedPackageSchema = z
	.object({
		packageId: z.string(),
		ownerOrgId: z.string(),
		ownerHandle: z.string().nullable(),
		sourceId: z.string(),
		name: z.string(),
		deleted: z.boolean(),
		deletedAt: z.string().nullable(),
		hasApp: z.boolean(),
		internetVisibleApp: z.boolean(),
	})
	.nullable()
const usageCountSchema = z
	.object({
		count: countSchema.nullable(),
		status: z.enum(['retained_records', 'unavailable']),
	})
	.describe(
		'Counts only retained records attributable to the exact source and commit under the matched owners. Not a complete traffic total. Null means unavailable, not zero.',
	)

export const adminCredentialNeedsBackfillIdentifyCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		contextRuns: 'deny',
		name: 'adminCredentialNeedsBackfillIdentify',
		description:
			'Site-admin-only, read-only identification of retained package versions missing a stored credential-needs closure. Follow nextCursor until null, even on pages with no matches. Returns private package and org IDs for operational review. Do not share the result publicly. Does not write closures or recover snapshots into storage.',
		keywords: ['admin', 'credential needs', 'closure', 'backfill', 'packages'],
		inputSchema: z.object({
			cursor: z
				.string()
				.min(1)
				.max(1024)
				.optional()
				.describe('Opaque nextCursor from this capability.'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(credentialNeedsIdentifyMaxLimit)
				.optional()
				.describe('Maximum versions scanned per page. Defaults to 5.'),
		}),
		outputSchema: z.object({
			totalScanned: z.number().int().nonnegative(),
			versions: z.array(
				z.object({
					packageId: z.string(),
					ownerOrgId: z.string(),
					ownerHandle: z.string().nullable(),
					sourceId: z.string(),
					savedPackageByEntityId: savedPackageSchema,
					savedPackageBySourceId: savedPackageSchema,
					enabledJobs: countSchema.describe(
						'Enabled jobs matched by package or source ID.',
					),
					enabledTriggers: countSchema.describe(
						'On enablements matched by package ID or a matching cron job.',
					),
					webhooks: countSchema.describe(
						'Live webhook endpoints for the matched package IDs.',
					),
					usage30Days: z.object({
						since: z.string(),
						until: z.string(),
						executes: usageCountSchema.describe(
							'Unavailable: ad hoc executes do not track the package versions they use.',
						),
						jobRuns: usageCountSchema,
						appRequests: usageCountSchema,
					}),
					commit: z.string(),
					version: z
						.string()
						.nullable()
						.describe(
							'Version when present in the stored manifest or the matching active listing.',
						),
					reason: z.enum([
						'no_snapshot',
						'unrecoverable_dependency_closure',
						'conflicting_declarations',
						'backfillable',
						'other',
					]),
					errorClass: z
						.string()
						.optional()
						.describe('Sanitized error class for other failures.'),
					errorName: z.string().optional(),
					errorMessage: z.string().max(200).nullable().optional(),
					errorCauseName: z.string().max(200).optional(),
					errorCauseMessage: z.string().max(200).optional(),
					currentPublished: z.boolean(),
					serving: z
						.boolean()
						.describe(
							'Serving pointer, falling back to the published pointer when unset.',
						),
					held: z.boolean(),
					retainedArtifactOnly: z
						.boolean()
						.describe(
							'Retained artifact exists and no current, serving or held pointer references the commit.',
						),
					explicitPin: z
						.boolean()
						.describe(
							'An active community listing, an anonymous app approval, or another package’s retained bundle artifact pins this exact source and commit.',
						),
					communityListingPin: z.boolean(),
					internetVisibleAppPin: z
						.boolean()
						.describe(
							'The commit the active approval selects for anonymous visitors of an internet-visible package app.',
						),
					pinningArtifactCount: z
						.number()
						.int()
						.nonnegative()
						.describe(
							'Distinct retained artifacts from other live packages with this exact dependency pin, including transitive pins.',
						),
				}),
			),
			nextCursor: z.string().nullable(),
		}),
		handler(args, ctx) {
			return identifyCredentialNeedsBackfillVersions({ env: ctx.env, ...args })
		},
	})
