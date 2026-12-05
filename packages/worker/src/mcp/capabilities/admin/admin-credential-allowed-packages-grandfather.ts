import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	allowedPackagesGrandfatherScanLimitDefault,
	allowedPackagesGrandfatherScanLimitMax,
	runAllowedPackagesGrandfather,
} from '#worker/credentials/allowed-packages-grandfather.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { utcDaySchema } from './admin-credential-allowed-packages-would-block-report.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const inputSchema = z.object({
	dryRun: z
		.boolean()
		.optional()
		.describe(
			'When true (default), report the pairs without changing any list. Set false to add each package to its credential allowed list.',
		),
	logSince: utcDaySchema
		.optional()
		.describe(
			'First UTC day of would-block markers to cross-check (default 2026-10-23, when the log started).',
		),
	logLastSeenAfter: z
		.string()
		.datetime()
		.optional()
		.describe(
			'Only count log pairs last seen after this ISO time (for example, after the pre-binding rebuild) so stale-build markers drop out.',
		),
	includeLogOnly: z
		.boolean()
		.optional()
		.describe(
			'Include pairs found only in the would-block log (default true). They cover runtime-built names static analysis cannot resolve.',
		),
	cursor: z
		.string()
		.min(1)
		.optional()
		.describe('Resume after this saved_packages.id from a prior nextCursor.'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(allowedPackagesGrandfatherScanLimitMax)
		.optional()
		.describe(
			`Packages to inspect this step (default ${allowedPackagesGrandfatherScanLimitDefault}, max ${allowedPackagesGrandfatherScanLimitMax}).`,
		),
	packageIds: z.array(z.string().min(1)).min(1).max(90).optional(),
	ownerUserIds: z.array(z.string().min(1)).min(1).max(90).optional(),
})

const count = z.number().int().nonnegative()

const outputSchema = z.object({
	dryRun: z.boolean(),
	scannedPackages: count,
	staticScannedPackages: count,
	skippedUnpublished: count,
	skippedNoSnapshot: count,
	skippedUnadoptedFork: count,
	skippedEligibilityUnknown: count.describe(
		'Packages whose adoption or publication lookup failed. Their log markers never become grants.',
	),
	unparsedPackages: count,
	unresolvedPackages: count.describe(
		'Packages with runtime-built credential names, unparsed modules, or no source snapshot.',
	),
	pairs: count,
	staticPairs: count,
	logPairs: count,
	bothPairs: count,
	staticOnlyPairs: count,
	logOnlyPairs: count,
	logOnlyUnresolvedPairs: count,
	logOnlyAdoptedPairs: count,
	owners: count,
	credentials: count,
	packages: count,
	wouldGrant: count,
	granted: count,
	alreadyAllowed: count,
	missing: count,
	conflicts: count,
	nextCursor: z.string().nullable(),
	details: z.array(
		z.object({
			ownerId: z.string(),
			credentialId: z.string(),
			packageId: z.string(),
			accessKind: z.enum(['self_authored', 'adopted']),
			source: z.enum(['static', 'log', 'static+log']),
			packageUnresolved: z.boolean(),
			logLastSeenAt: z.string().nullable(),
			logObservations: count,
			outcome: z.enum([
				'would_grant',
				'granted',
				'already_allowed',
				'missing',
				'conflict',
			]),
		}),
	),
})

export const adminCredentialAllowedPackagesGrandfatherCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		destructive: false,
		name: 'adminCredentialAllowedPackagesGrandfather',
		contextRuns: 'deny',
		description:
			'Backfill #4129: match literal reads in published source and would-block markers to user credentials whose nonempty allowed_packages excludes the package. Community forks qualify only after adoption. dryRun defaults true (report only). Apply uses a guarded allowlist write and audit reason "grandfathered for #4129"; no owner notices. Share counts only. Page one call at a time until nextCursor is null.',
		keywords: [
			'admin',
			'credential',
			'allowed packages',
			'grandfather',
			'backfill',
			'4129',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			const dryRun = args.dryRun !== false
			return auditAdminCapabilityInvocation(
				ctx,
				'adminCredentialAllowedPackagesGrandfather',
				async () =>
					await runAllowedPackagesGrandfather({
						env: ctx.env,
						audit: dryRun
							? null
							: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
						dryRun,
						afterId: args.cursor ?? null,
						limit: args.limit,
						logSince: args.logSince ?? '2026-10-23',
						logLastSeenAfter: args.logLastSeenAfter ?? null,
						includeLogOnly: args.includeLogOnly,
						packageIds: args.packageIds,
						ownerUserIds: args.ownerUserIds,
					}),
				{
					successReason: (result) =>
						`dry_run=${result.dryRun};scanned=${result.scannedPackages};pairs=${result.pairs};static=${result.staticPairs};log=${result.logPairs};unresolved=${result.unresolvedPackages};granted=${result.granted};conflicts=${result.conflicts}`,
				},
			)
		},
	})
