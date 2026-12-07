import { z } from 'zod'
import {
	orgTransferApplyInstanceId,
	orgTransferWorkflows,
} from '#worker/package-transfer/apply-workflow.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	type OrgTransferResult,
	orgTransferSteps,
	runOrgResourceTransfer,
} from '#worker/org-transfer/apply.ts'
import { orgTransferMemoriesStayNote } from '#worker/org-transfer/report.ts'
import { defaultOrgTransferEffects } from '#worker/org-transfer/effects.ts'
import { orgTransferFindingCodes } from '#worker/org-transfer/findings.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const orgSchema = z.object({ id: z.string(), slug: z.string() })
const entryNameSchema = z.object({
	scope: z.string(),
	binding: z.string(),
	name: z.string(),
})
const findingSchema = z.object({
	code: z.enum(orgTransferFindingCodes),
	message: z.string(),
	table: z.string().optional(),
	subject: z.string().optional(),
	details: z
		.object({
			profile_name: z.string().nullable(),
			acting_person: z.string().nullable(),
			app_profile: z.boolean(),
			permissions: z.array(z.string()),
			expires_at: z.string().nullable(),
			profile_expires_at: z.string().nullable(),
			resource_name: z.string(),
		})
		.optional(),
})

export const orgTransferOutputSchema = z.object({
	mode: z.enum(['dry-run', 'apply']),
	outcome: z.enum(['planned', 'started', 'refused', 'failed', 'applied']),
	applied: z.boolean(),
	fingerprint: z.string(),
	workflow: z
		.object({
			instance_id: z.string(),
			status_capability: z.literal('adminOrgTransferApplyStatus'),
		})
		.optional(),
	from: orgSchema,
	to: orgSchema,
	counts: z.record(z.string(), z.number()),
	packages: z.array(
		z.object({
			id: z.string(),
			from_name: z.string(),
			to_name: z.string(),
		}),
	),
	package_releases: z
		.array(
			z.object({
				id: z.string(),
				staging: z.union([
					z.object({
						content_hash: z.string(),
						commit: z.string(),
						ref: z.string(),
						expires_at: z.string(),
						capability_fingerprint: z.string(),
					}),
					z.object({
						failure: z.string(),
						message: z.string().optional(),
						build_diagnostic: z
							.object({
								code: z.enum([
									'target_dependency_unavailable',
									'artifact_build_error',
								]),
								message: z.string(),
							})
							.optional(),
					}),
				]),
				approvals: z.array(
					z.object({
						id: z.string(),
						kind: z.string(),
						action: z.enum(['carry', 'reset']),
						reason: z.string(),
						staging_failure: z.string().optional(),
					}),
				),
			}),
		)
		.optional(),
	repos: z.array(z.string()),
	secrets: z.array(entryNameSchema),
	integrations: z.array(z.string()),
	oauth_apps: z.array(z.string()),
	mcp_servers: z.array(z.object({ id: z.string(), name: z.string() })),
	webhooks: z.array(
		z.object({
			package: z.string(),
			name: z.string(),
			url_changed: z.literal(true),
			old_path_prefix: z.string(),
			new_path_prefix: z.string(),
			manage_path: z.string(),
		}),
	),
	enablements: z.array(
		z.object({
			package: z.string(),
			trigger_kind: z.string(),
			trigger_name: z.string(),
			state: z.string(),
			enabler_user_id: z.string(),
			enabler_is_target_member: z.boolean(),
		}),
	),
	jobs: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			package: z.string(),
			schedule: z.string(),
		}),
	),
	storages: z.array(z.object({ storage_id: z.string(), kind: z.string() })),
	orphans: z.array(
		z.object({ table: z.string(), key: z.string(), reason: z.string() }),
	),
	clashes: z.array(findingSchema),
	blockers: z.array(findingSchema),
	warnings: z.array(findingSchema),
	kept: z.object({
		memories: z.object({
			count: z.number().int().nonnegative(),
			note: z.literal(orgTransferMemoriesStayNote),
		}),
	}),
	refusals: z.array(findingSchema),
	failure: z
		.object({
			committed: z.literal(false),
			failed_step: z.enum(orgTransferSteps),
			failed_undo: z.array(z.string()).optional(),
			backup_key: z.string().nullable(),
			message: z.string(),
		})
		.nullable(),
	backup_key: z.string().nullable(),
	storage_copies: z.array(
		z.object({
			storage_id: z.string(),
			kv_entries: z.number(),
			sql_rows: z.record(z.string(), z.number()),
		}),
	),
	leftovers: z.record(z.string(), z.number()),
	post_commit_warnings: z.array(findingSchema),
	mcp_connections: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			source_removed: z.boolean(),
			state: z.string().nullable(),
			needs_authorization: z.boolean(),
			authorize_url: z.string().nullable(),
		}),
	),
})

/** Capability output for a transfer result (org or selected packages). */
export function orgTransferResultOutput(result: OrgTransferResult) {
	return {
		mode: result.mode,
		outcome: result.outcome,
		applied: result.applied,
		fingerprint: result.fingerprint,
		...result.summary,
		refusals: result.refusals,
		failure: result.failure,
		backup_key: result.backupKey,
		storage_copies: result.storage.map((copy) => ({
			storage_id: copy.storageId,
			kv_entries: copy.kvEntries,
			sql_rows: copy.sqlRows,
		})),
		leftovers: result.leftovers,
		post_commit_warnings: result.postCommitWarnings,
		mcp_connections: result.mcpConnections,
	}
}

export const adminOrgResourceTransferCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminOrgResourceTransfer',
		contextRuns: 'deny',
		description:
			'Admin only: move live packages, repos, sources, credentials, apps, webhooks, package storage/jobs and enablements between orgs. Memories, email inboxes, usage, run logs, billing and meters stay. Dry-run first for counts, names, clashes, blockers, orphans and plan fingerprint. Apply refuses clashes, blockers, changed expectedFingerprint or orphans unless skipOrphans (deletes skipped orphans). Pre-commit failure returns committed: false, failed_step, optional failed_undo and backup_key; moves nothing. Apply holds both org leases, backs up rows, reseals credentials, copies storage, repoints rows atomically, updates names to @<target>/<kody_id>, bumps access epochs and audits. Results include backup, pending MCP authorize URLs and old/new webhook prefixes, never credential values or URL secrets. Follow with owner-scope-follows-registry to update imports.',
		keywords: [
			'admin',
			'org',
			'transfer',
			'move resources',
			'team',
			'migration',
		],
		destructive: true,
		inputSchema: z.object({
			fromOrgId: z.string().min(1).describe('Source org id (orgs.id).'),
			toOrgId: z.string().min(1).describe('Target org id (orgs.id).'),
			mode: z
				.enum(['dry-run', 'apply'])
				.describe(
					'dry-run stages package releases without moving resources; apply starts the transfer workflow.',
				),
			skipOrphans: z
				.boolean()
				.optional()
				.describe(
					'Leave rows whose parent no longer exists out of the move and delete them.',
				),
			expectedFingerprint: z
				.string()
				.min(1)
				.optional()
				.describe(
					'The fingerprint from a reviewed dry-run. apply refuses (plan_drifted) if the plan changed since.',
				),
		}),
		outputSchema: orgTransferOutputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminOrgResourceTransfer',
				async () => {
					const actor = ctx.callerContext.user
					if (!actor) throw new Error('A signed-in admin is required.')
					const baseUrl = getAppBaseUrl({
						env: ctx.env,
						requestUrl: ctx.callerContext.baseUrl,
					})
					const apply = args.mode === 'apply'
					const identity = {
						userId: actor.userId,
						username: actor.username ?? null,
					}
					const result = await runOrgResourceTransfer({
						db: ctx.env.APP_DB,
						effects: defaultOrgTransferEffects({
							env: ctx.env,
							baseUrl,
							actor: identity,
						}),
						actorUserId: actor.userId,
						fromOrgId: args.fromOrgId,
						toOrgId: args.toOrgId,
						mode: 'dry-run',
						skipOrphans: args.skipOrphans ?? false,
						expectedFingerprint: args.expectedFingerprint,
					})
					const output = orgTransferResultOutput(result)
					if (!apply || result.outcome === 'failed') return output
					const fingerprint = args.expectedFingerprint
					if (!fingerprint || result.refusals.length > 0) {
						return {
							...output,
							mode: 'apply' as const,
							outcome: 'refused' as const,
							refusals: fingerprint
								? output.refusals
								: [
										...output.refusals,
										{
											code: 'plan_drifted' as const,
											message:
												'Apply needs a reviewed plan. Run a fresh dry run.',
										},
									],
						}
					}
					const id = orgTransferApplyInstanceId()
					await orgTransferWorkflows(ctx.env).create({
						id,
						params: {
							actor: identity,
							baseUrl,
							fromOrgId: args.fromOrgId,
							toOrgId: args.toOrgId,
							packageIds: [],
							credentialIds: [],
							expectedFingerprint: fingerprint,
							wholeOrg: { skipOrphans: args.skipOrphans ?? false },
						},
					})
					return {
						...output,
						mode: 'apply' as const,
						outcome: 'started' as const,
						workflow: {
							instance_id: id,
							status_capability: 'adminOrgTransferApplyStatus' as const,
						},
					}
				},
				{
					resultOf: (result) =>
						result.outcome === 'refused' || result.outcome === 'failed'
							? 'failure'
							: 'success',
					successReason: (result) =>
						`mode=${result.mode};outcome=${result.outcome};${result.failure ? `failed_step=${result.failure.failed_step};failed_undo=${result.failure.failed_undo?.join(',') ?? 'none'};` : ''}fingerprint=${result.fingerprint};from=${result.from.id};to=${result.to.id};packages=${result.packages.length};orphans=${result.orphans.length};clashes=${result.clashes.length};blockers=${result.blockers.length};refusals=${result.refusals.map((finding) => finding.code).join(',')};backup=${result.backup_key ?? 'none'}`,
				},
			)
		},
	},
)
