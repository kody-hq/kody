import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { listSavedPackagesPage } from '#worker/package-registry/repo.ts'
import { runProtectedMainMigrationForPackage } from '#worker/package-capabilities/package-merge-requests.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const outcomeSchema = z.object({
	package_id: z.string(),
	owner_user_id: z.string(),
	source_id: z.string(),
	outcome: z.enum([
		'consistent',
		'pending',
		'migrated',
		'main_moved',
		'never_published',
		'not_locked',
		'failed',
	]),
	default_branch: z.string().optional(),
	default_branch_head: z.string().nullable().optional(),
	pending_branch: z.string().optional(),
	pending_commit: z.string().optional(),
	request_id: z.string().optional(),
	request_url: z.string().optional(),
	backup_key: z.string().optional(),
	tokens_checked: z.number().int().nonnegative().optional(),
	tokens_revoked: z.number().int().nonnegative().optional(),
	tokens_would_revoke: z.number().int().nonnegative().optional(),
	error: z.string().optional(),
})

const inputSchema = z.object({
	dryRun: z.boolean().optional().describe('Defaults to true.'),
	cursor: z.string().min(1).optional(),
	limit: z.number().int().min(1).max(200).optional(),
	packageIds: z
		.array(z.string().min(1))
		.min(1)
		.max(90)
		.optional()
		.describe('Apply requires explicit packageIds.'),
})

const outputSchema = z.object({
	dryRun: z.boolean(),
	scannedPackages: z.number().int().nonnegative(),
	migrated: z.number().int().nonnegative(),
	pending: z.number().int().nonnegative(),
	main_moved: z.number().int().nonnegative(),
	never_published: z.number().int().nonnegative(),
	failed: z.number().int().nonnegative(),
	next_cursor: z.string().nullable(),
	outcomes: z.array(outcomeSchema),
})

export const adminProtectedMainMigrateCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminProtectedMainMigrate',
		contextRuns: 'deny',
		destructive: true,
		description:
			'Migrate pending commits from protected package default branches into pending branches and open merge requests. Dry-run is the default. Apply requires packageIds. Each package is backed up before refs change; the default branch is reset to published_commit only if it still points at the moved tip. Page dry-run scans with nextCursor.',
		keywords: [
			'admin',
			'package',
			'protected main',
			'migration',
			'merge request',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			const dryRun = args.dryRun !== false
			if (!dryRun && !args.packageIds?.length) {
				throw new McpCallerError(
					'Apply requires packageIds. Run with dryRun first to list candidates.',
				)
			}
			return auditAdminCapabilityInvocation(
				ctx,
				'adminProtectedMainMigrate',
				async () => {
					const packages = args.packageIds
						? null
						: await listSavedPackagesPage(ctx.env.APP_DB, {
								afterId: args.cursor ?? null,
								limit: args.limit ?? 50,
							})
					const outcomes = []
					for (const packageId of args.packageIds ??
						(packages ?? []).map((savedPackage) => savedPackage.id)) {
						outcomes.push(
							await runProtectedMainMigrationForPackage({
								env: ctx.env,
								packageId,
								dryRun: args.packageIds ? dryRun : true,
							}),
						)
					}
					const nextCursor =
						!args.packageIds && outcomes.length === (args.limit ?? 50)
							? (outcomes.at(-1)?.packageId ?? null)
							: null
					return {
						dryRun,
						scannedPackages: outcomes.length,
						migrated: outcomes.filter((entry) => entry.outcome === 'migrated')
							.length,
						pending: outcomes.filter((entry) => entry.outcome === 'pending')
							.length,
						main_moved: outcomes.filter(
							(entry) => entry.outcome === 'main_moved',
						).length,
						never_published: outcomes.filter(
							(entry) => entry.outcome === 'never_published',
						).length,
						failed: outcomes.filter((entry) => entry.outcome === 'failed')
							.length,
						next_cursor: nextCursor,
						outcomes: outcomes.map((entry) => ({
							package_id: entry.packageId,
							owner_user_id: entry.ownerUserId,
							source_id: entry.sourceId,
							outcome: entry.outcome,
							...(entry.defaultBranch !== undefined
								? { default_branch: entry.defaultBranch }
								: {}),
							...(entry.defaultBranchHead !== undefined
								? { default_branch_head: entry.defaultBranchHead }
								: {}),
							...(entry.pendingBranch
								? { pending_branch: entry.pendingBranch }
								: {}),
							...(entry.pendingCommit
								? { pending_commit: entry.pendingCommit }
								: {}),
							...(entry.requestId ? { request_id: entry.requestId } : {}),
							...(entry.requestUrl ? { request_url: entry.requestUrl } : {}),
							...(entry.backupKey ? { backup_key: entry.backupKey } : {}),
							...(entry.tokensChecked !== undefined
								? { tokens_checked: entry.tokensChecked }
								: {}),
							...(entry.tokensRevoked !== undefined
								? { tokens_revoked: entry.tokensRevoked }
								: {}),
							...(entry.tokensWouldRevoke !== undefined
								? { tokens_would_revoke: entry.tokensWouldRevoke }
								: {}),
							...(entry.error ? { error: entry.error } : {}),
						})),
					}
				},
				{
					successReason: (result) =>
						`dry_run=${result.dryRun};scanned=${result.scannedPackages};migrated=${result.migrated};pending=${result.pending};failed=${result.failed}`,
				},
			)
		},
	},
)
