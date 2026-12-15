import { z } from 'zod'
import { filesTransferSelectionSchema } from '#worker/org-transfer/files-plan.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { getKodyPackageDependencySchema } from '#worker/package-registry/types.ts'
import { runPackageTransfer } from '#worker/package-transfer/run.ts'
import {
	orgTransferApplyInstanceId,
	orgTransferWorkflows,
	packageTransferDryRunIdPrefix,
} from '#worker/package-transfer/apply-workflow.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'
import {
	orgTransferOutputSchema,
	orgTransferResultOutput,
} from './admin-org-resource-transfer.ts'

const redirectSchema = z.object({
	old_owner_id: z.string(),
	old_slug: z.string(),
	package_id: z.string(),
})

export const enablementTransferModeSchema = z.enum(['move', 'leave'])

const dependencyRewriteSchema = z.object({
	from: getKodyPackageDependencySchema().max(256),
	to: getKodyPackageDependencySchema().max(256),
})
export const dependencyRewritesInput = z
	.array(dependencyRewriteSchema)
	.max(50)
	.optional()
	.describe(
		'Rewrite static imports of source packages left behind to published, serving packages in the destination. Use the same mappings for dry run and apply.',
	)

const subscriptionRepointSchema = z.object({
	packageId: z.string().min(1).max(128),
	fromTopic: z.string().min(1).max(512),
	toTopic: z.string().min(1).max(512),
	emitterPackageId: z.string().min(1).max(128),
})

export const subscriptionRepointsInput = z
	.array(subscriptionRepointSchema)
	.max(50)
	.optional()
	.describe(
		'Repoint declared subscriptions of moving packages to topics published by destination packages or packages moving in this batch.',
	)

const credentialUseSchema = z.object({
	package_id: z.string(),
	package: z.string(),
	status: z.enum(['resolved', 'unknown']),
	unknown_reason: z.string().optional(),
	uses: z.array(
		z.object({
			credential_id: z.string(),
			credential: z.string(),
			via: z.string().nullable(),
			how: z.enum(['mapping', 'auto', 'name', 'literal']),
			ref: z.string(),
		}),
	),
})

const credentialTransferDetailsSchema = z.object({
	credential_ids: z.array(z.string()),
	credentials: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			kind: z.string(),
			provider: z.string().nullable(),
			from_owner: z.enum(['personal', 'org']),
			to_owner: z.enum(['personal', 'org']),
			allowed_hosts: z.array(z.string()),
			allowed_packages: z.array(z.string()),
			placement: z.unknown(),
			placement_origin: z.string().nullable(),
			fill_placement_opt_in: z
				.object({
					query: z.boolean(),
					path: z.boolean(),
					body: z.boolean(),
					source: z.string(),
				})
				.nullable(),
			local_reads: z.enum(['off', 'reset_off']),
			raw_signing: z.enum(['off', 'reset_off']),
			updated_at: z.string().optional(),
			platform_app_slug: z.string().optional(),
			account_label: z.string().nullable().optional(),
			requested_scopes: z.array(z.string()).optional(),
			granted_scopes: z.array(z.string()).nullable().optional(),
			grant_revision: z.string().optional(),
		}),
	),
	mappings_moved: z.array(
		z.object({
			id: z.string(),
			package: z.string(),
			need: z.string(),
			target: z.string(),
		}),
	),
	source_users: z.array(
		z.object({
			credential: z.string(),
			kind: z.enum([
				'mapping',
				'grant',
				'org_grant',
				'app',
				'webhook',
				'secret_provider',
				'code',
			]),
			subject: z.string(),
		}),
	),
	dormant_org_grants: z.array(
		z.object({ credential: z.string(), org_id: z.string() }),
	),
	paused_enablements: z.array(
		z.object({ credential: z.string(), enablement_id: z.string() }),
	),
})

export const packageTransferTimingsSchema = z
	.array(
		z.object({
			phase: z.string(),
			package_id: z.string().optional(),
			elapsed_ms: z.number().int().nonnegative(),
			completed: z.boolean(),
		}),
	)
	.nullable()
	.describe(
		'Dry-run wall time in milliseconds by phase, including each staged package and build. Excluded from the plan fingerprint.',
	)

export const packageTransferDetailsSchema = z.object({
	transfer: z.literal('packages'),
	package_ids: z.array(z.string()),
	enablements_mode: enablementTransferModeSchema,
	enablements: z.array(
		z.object({
			package: z.string(),
			trigger_kind: z.string(),
			trigger_name: z.string(),
			state: z.string(),
			enabler: z.string(),
			enabler_is_target_member: z.boolean(),
			disposition: z.enum(['move', 'stay']),
			reverify_after_apply: z
				.object({
					mapped_credential_needs: z.array(z.string()),
					credentials: z.string(),
					approvals: z.string(),
					event_routing: z.string(),
				})
				.optional(),
		}),
	),
	redirects_added: z.array(redirectSchema),
	redirects_restored: z.array(redirectSchema),
	redirects_ended: z.array(redirectSchema),
	package_secrets: z.array(
		z.object({ package: z.string(), name: z.string(), set_url: z.string() }),
	),
	credentials: z.array(
		z.object({
			package: z.string(),
			need: z.string(),
			connect_url: z.string(),
		}),
	),
	app_hosts: z.array(
		z.object({
			package: z.string(),
			old_label: z.string(),
			new_label: z.string(),
		}),
	),
	follows: z.array(z.object({ package: z.string(), count: z.number() })),
	forks: z.number(),
	webhooks_kept: z.array(
		z.object({
			package: z.string(),
			name: z.string(),
			old_path_prefix: z.string(),
		}),
	),
	credential_use: z
		.array(credentialUseSchema)
		.optional()
		.describe(
			'dry-run only, outside the fingerprint: credentials each moved package uses in the source: stored mappings, needs that auto-resolve, and {{secret:name}} in its own or any imported package code (the whole recorded import graph; `via` names the import). status unknown means it could not be read, not that it uses none.',
		),
	credential_transfer: credentialTransferDetailsSchema
		.optional()
		.describe('Set when the batch also moves credentials.'),
	dependency_rewrites: z
		.array(
			dependencyRewriteSchema.extend({
				package_id: z.string(),
				source_id: z.string(),
				serving_commit: z.string(),
			}),
		)
		.optional(),
	subscription_repoints: z
		.array(
			subscriptionRepointSchema.extend({
				subscriberCommit: z.string(),
				emitterCommit: z.string(),
				movingEmitter: z.boolean(),
			}),
		)
		.optional(),
})

export async function ownsOrg(db: D1Database, orgId: string, userId: string) {
	const row = await db
		.prepare(
			`SELECT 1 AS ok FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND role = 'owner' AND deleted_at IS NULL`,
		)
		.bind(orgId, userId)
		.first<{ ok: number }>()
	return row !== null
}

export const adminPackageTransferCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPackageTransfer',
		contextRuns: 'deny',
		description:
			'Admin-only: move selected packages (by package id) from one org to another; the acting admin must own both orgs. Package ids stay the same; each package becomes @<target>/<kody_id>. Moves code, git history, published versions, package storage (copied under a short StorageRunner freeze; callers retry), package jobs, webhooks (URLs and signing secrets keep working; the sealed verification secret is resealed in place), the community listing (same id, ratings, forks) and follows. Enablements (including subscriptions) move with their states by default, like adminOrgResourceTransfer. Set enablements: "leave" to retain off non-webhook enablements in the source; apply refuses if any selected package has a webhook enablement in any state or another enablement that is on or paused. Webhook enablements must move with their endpoints. The dry run lists each enablement, its enabler and target membership, whether it moves or stays, and what to re-verify in the target after apply. Credentials (unless moved with adminCredentialTransfer), package secrets, repos, integrations, OAuth apps, MCP servers, team and member access do not move: dry-run lists each with a set or connect link in the target. Old @<source>/<name> URLs (webhooks, git, package and listing pages, app hosts) keep serving and old kody: imports keep resolving for callers in the target org with a deprecation warning, until a package with that name is created in or moved into the source org (that ends the redirect, like GitHub). Moving a package back restores its old name. dry-run lists the credentials each package uses, directly or through imported packages (unknown when unreadable), and returns the plan, coded clashes, blockers (old-org importers, broken event edges, missing webhook signing secrets) and warnings, the redirects it adds, restores and ends, and a plan fingerprint. apply refuses on any clash or blocker or a fingerprint drift, holds both orgs\u2019 write leases, writes an R2 backup, switches ownership in one D1 batch with the redirect rows and a package_transfers record, and writes org audit events on both orgs. Audited.',
		keywords: [
			'admin',
			'package',
			'transfer',
			'move package',
			'org',
			'redirect',
		],
		destructive: true,
		inputSchema: z.object({
			fromOrgId: z.string().min(1).describe('Source org id (orgs.id).'),
			toOrgId: z.string().min(1).describe('Target org id (orgs.id).'),
			packageIds: z
				.array(z.string().min(1))
				.min(1)
				.max(100)
				.optional()
				.describe('Saved package ids (saved_packages.id) to move together.'),
			files: filesTransferSelectionSchema.optional(),
			mode: z
				.enum(['dry-run', 'apply'])
				.describe(
					'dry-run stages package releases without moving resources; apply starts the transfer workflow.',
				),
			subscriptionRepoints: subscriptionRepointsInput,
			dependencyRewrites: dependencyRewritesInput,
			enablements: enablementTransferModeSchema
				.optional()
				.describe(
					'Defaults to move, preserving enablement states. leave keeps off non-webhook rows in the source and refuses apply if any selected enablement is a webhook, on, or paused. Use the same option for dry-run and apply.',
				),
			expectedFingerprint: z
				.string()
				.min(1)
				.optional()
				.describe(
					'The fingerprint from a reviewed dry-run. apply refuses (plan_drifted) if the plan changed since.',
				),
			dryRunJobId: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Apply a completed async dry run. Supply the same expectedFingerprint and selection.',
				),
			sourceReferenceCursor: z
				.string()
				.min(1)
				.optional()
				.describe(
					'dry-run only: source_reference_scan.next_cursor from an earlier dry run, to scan the next page of old-org bundles for kody: references. The fingerprint does not depend on it.',
				),
		}),
		outputSchema: orgTransferOutputSchema.extend({
			scope: packageTransferDetailsSchema,
			timings: packageTransferTimingsSchema,
			source_reference_scan: z
				.object({
					scanned: z.number().int().nonnegative(),
					next_cursor: z.string().nullable(),
					references: z.array(
						z.object({
							importer_id: z.string(),
							importer: z.string(),
							package_id: z.string(),
							package: z.string(),
						}),
					),
				})
				.nullable()
				.describe(
					'dry-run only: a bounded page of the scan of old-org serving bundles for kody: specifiers of moved packages (static or dynamic; runtime-built specifiers are invisible). Hits are also warnings. When next_cursor is set, dry-run again with sourceReferenceCursor to scan the rest.',
				),
		}),
		async handler(args, ctx) {
			const admin = await resolveActingAdminPerson(ctx)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageTransfer',
				async () => {
					if (args.fromOrgId === args.toOrgId) {
						throw new McpCallerError('fromOrgId and toOrgId must differ.')
					}
					const [ownsFrom, ownsTo] = await Promise.all([
						ownsOrg(ctx.env.APP_DB, args.fromOrgId, admin.stableUserId),
						ownsOrg(ctx.env.APP_DB, args.toOrgId, admin.stableUserId),
					])
					if (!ownsFrom || !ownsTo) {
						throw new McpCallerError(
							'adminPackageTransfer needs you to own both orgs.',
						)
					}
					const baseUrl = getAppBaseUrl({
						env: ctx.env,
						requestUrl: ctx.callerContext.baseUrl,
					})
					const apply = args.mode === 'apply'
					const actor = {
						userId: admin.stableUserId,
						username: admin.username,
					}
					const packageIds = [...new Set(args.packageIds ?? [])]
					if (!packageIds.length && !args.files)
						throw new McpCallerError('Select packages, Files, or both.')
					if (args.files && (!apply || !args.dryRunJobId))
						throw new McpCallerError(
							'Files transfers need a completed background dry run. Use adminPackageTransferDryRunJob.',
						)
					if (apply && !args.expectedFingerprint) {
						throw new McpCallerError(
							'Apply needs a reviewed plan. Run a fresh dry run.',
						)
					}
					const dryRunJobId = args.dryRunJobId
					const reviewedFiles = dryRunJobId
						? await (async () => {
								if (!apply)
									throw new McpCallerError(
										'dryRunJobId is only valid for apply.',
									)
								return verifyCompletedDryRunJob(ctx.env, admin.stableUserId, {
									dryRunJobId,
									expectedFingerprint: args.expectedFingerprint,
									enablements: args.enablements,
									files: args.files,
								})
							})()
						: undefined
					const result = await runPackageTransfer({
						env: ctx.env,
						baseUrl,
						actor,
						fromOrgId: args.fromOrgId,
						toOrgId: args.toOrgId,
						packageIds,
						subscriptionRepoints: args.subscriptionRepoints,
						dependencyRewrites: args.dependencyRewrites,
						enablements: args.enablements,
						mode: 'dry-run',
						skipScans: apply,
						expectedFingerprint:
							reviewedFiles?.packageFingerprint ?? args.expectedFingerprint,
						dryRunJobId: args.dryRunJobId,
						sourceReferenceCursor: args.sourceReferenceCursor,
					})
					const output = orgTransferResultOutput(result)
					const id =
						apply && result.refusals.length === 0
							? orgTransferApplyInstanceId()
							: undefined
					if (id) {
						await orgTransferWorkflows(ctx.env).create({
							id,
							params: {
								actor,
								baseUrl,
								fromOrgId: args.fromOrgId,
								toOrgId: args.toOrgId,
								packageIds,
								subscriptionRepoints: args.subscriptionRepoints,
								dependencyRewrites: args.dependencyRewrites,
								enablements: args.enablements,
								credentialIds: [],
								expectedFingerprint: args.expectedFingerprint!,
								dryRunJobId: args.dryRunJobId,
								...(reviewedFiles && { reviewedFiles }),
							},
						})
					}
					const scan = result.sourceReferenceScan
					return {
						...output,
						...(reviewedFiles && { fingerprint: args.expectedFingerprint! }),
						timings: result.timings,
						...(apply
							? {
									mode: 'apply' as const,
									outcome: id ? ('started' as const) : ('refused' as const),
								}
							: {}),
						...(id
							? {
									workflow: {
										instance_id: id,
										status_capability: 'adminOrgTransferApplyStatus' as const,
									},
								}
							: {}),
						warnings: [
							...output.warnings,
							...(result.credentialUse?.warnings ?? []),
							...(scan?.warnings ?? []),
						],
						scope: packageTransferDetailsSchema.parse({
							...output.scope,
							...(result.credentialUse
								? { credential_use: result.credentialUse.uses }
								: {}),
						}),
						source_reference_scan: scan && {
							scanned: scan.scanned,
							next_cursor: scan.next_cursor,
							references: scan.references,
						},
					}
				},
				{
					resultOf: (result) =>
						result.outcome === 'refused' || result.outcome === 'failed'
							? 'failure'
							: 'success',
					successReason: (result) =>
						`mode=${result.mode};outcome=${result.outcome};${result.failure ? `failed_step=${result.failure.failed_step};` : ''}fingerprint=${result.fingerprint};from=${result.from.id};to=${result.to.id};packages=${result.scope.package_ids.join(',')};redirects_added=${result.scope.redirects_added.length};redirects_restored=${result.scope.redirects_restored.length};redirects_ended=${result.scope.redirects_ended.length};blockers=${result.blockers.length};refusals=${result.refusals.map((finding) => finding.code).join(',')};backup=${result.backup_key ?? 'none'}`,
				},
			)
		},
	},
)

/** Checks the actor's completed job, reviewed fingerprint and enablement mode. */
export async function verifyCompletedDryRunJob(
	env: Env,
	actorId: string,
	input: {
		dryRunJobId: string
		expectedFingerprint: string | undefined
		enablements: z.infer<typeof enablementTransferModeSchema> | undefined
		files?: z.infer<typeof filesTransferSelectionSchema>
	},
) {
	const job = await readDryRunJob(env, actorId, input.dryRunJobId)
	const plan = job.output as {
		outcome?: string
		enablements?: unknown
		reviewedFiles?: {
			selection: z.infer<typeof filesTransferSelectionSchema>
			fingerprint: string
			packageFingerprint: string
		}
		plan?: {
			fingerprint?: string
			files?: unknown
			sourceReferenceScan?: { next_cursor?: string | null } | null
			credentialUse?: { warnings?: Array<{ code?: string }> } | null
		}
		credential_use_scan?: {
			next_cursor?: string | null
			unknown?: Array<unknown>
		} | null
	} | null
	if (
		plan?.plan?.sourceReferenceScan?.next_cursor != null ||
		plan?.credential_use_scan?.next_cursor != null ||
		plan?.credential_use_scan?.unknown?.length ||
		plan?.plan?.credentialUse?.warnings?.some(
			({ code }) => code === 'credential_use_unknown',
		)
	)
		throw new McpCallerError(
			'Apply needs a completed dry-run job with complete scan evidence. Run a fresh dry run.',
		)
	if (
		job.status !== 'complete' ||
		plan?.outcome !== 'complete' ||
		!plan.plan ||
		plan.plan.fingerprint !== input.expectedFingerprint
	)
		throw new McpCallerError(
			'Apply needs the fingerprint of the completed dry-run job.',
		)
	if (plan.enablements !== (input.enablements ?? 'move'))
		throw new McpCallerError(
			'Apply needs the same enablements mode as the completed dry-run job.',
		)
	const selectionKey = (selection: typeof input.files) =>
		selection === 'all'
			? 'all'
			: selection && JSON.stringify([...new Set(selection.rootIds)].sort())
	if (
		(plan.plan.files !== undefined && !plan.reviewedFiles) ||
		selectionKey(plan.reviewedFiles?.selection) !== selectionKey(input.files)
	)
		throw new McpCallerError(
			'Apply needs the same Files selection and complete evidence from the dry-run job.',
		)
	return plan.reviewedFiles
}

async function readDryRunJob(env: Env, actorId: string, instanceId: string) {
	const prefix = await packageTransferDryRunIdPrefix(actorId)
	if (
		!instanceId.startsWith(prefix) ||
		!/^[0-9a-f-]{36}$/.test(instanceId.slice(prefix.length))
	)
		throw new McpCallerError('No matching package transfer dry-run job.')
	const workflows = orgTransferWorkflows(env)
	const status = await (async () => {
		try {
			return await (await workflows.get(instanceId)).status()
		} catch (error) {
			if (
				error instanceof Error &&
				/^(?:instance\.not_found|(?:workflow )?instance (?:does not exist|not found)[.!]?)$/i.test(
					error.message,
				)
			)
				throw new McpCallerError('No matching package transfer dry-run job.')
			throw error
		}
	})()
	const orgs = z
		.object({ fromOrgId: z.string(), toOrgId: z.string() })
		.safeParse(status.output)
	if (status.output != null) {
		if (!orgs.success)
			throw new McpCallerError('No matching package transfer dry-run job.')
		const owned = await Promise.all([
			ownsOrg(env.APP_DB, orgs.data.fromOrgId, actorId),
			ownsOrg(env.APP_DB, orgs.data.toOrgId, actorId),
		])
		if (!owned.every(Boolean))
			throw new McpCallerError('The acting admin must own both orgs.')
	}
	return status
}

export const adminPackageTransferDryRunJobCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPackageTransferDryRunJob',
		contextRuns: 'deny',
		description:
			'Start a checkpointed transfer dry run or poll an existing job. Never applies a transfer. Start with both org IDs and package IDs, a Files selection, or both; poll with instanceId. Optional credentialIds plan the combined batch of adminCredentialTransfer: the job pages the credential-use scan of packages that stay in the source in durable steps and reports it as result.credential_use_scan. Apply a completed job with adminCredentialTransfer when moving credentials or adminPackageTransfer otherwise. Pass dryRunJobId, the job fingerprint, and the same selection, subscriptionRepoints, dependencyRewrites and enablements.',
		keywords: ['admin', 'package', 'transfer', 'dry-run', 'workflow'],
		inputSchema: z.object({
			instanceId: z.string().min(1).optional(),
			fromOrgId: z.string().min(1).optional(),
			toOrgId: z.string().min(1).optional(),
			packageIds: z.array(z.string().min(1)).min(1).max(16).optional(),
			files: filesTransferSelectionSchema.optional(),
			credentialIds: z
				.array(z.string().min(1))
				.min(1)
				.max(20)
				.optional()
				.describe(
					'Credential ids to move in the same batch (as adminCredentialTransfer).',
				),
			subscriptionRepoints: subscriptionRepointsInput,
			dependencyRewrites: dependencyRewritesInput,
			enablements: enablementTransferModeSchema
				.optional()
				.describe(
					'Defaults to move. Use the same enablements mode for dry run and apply.',
				),
			sourceReferenceCursor: z.string().min(1).optional(),
			credentialUseCursor: z
				.string()
				.min(1)
				.optional()
				.describe(
					'result.credential_use_scan.next_cursor from an earlier job, to scan on from there. The fingerprint does not depend on it.',
				),
		}),
		outputSchema: z.object({
			instance_id: z.string(),
			status: z.string(),
			result: z.unknown().nullable(),
			error: z.string().nullable(),
		}),
		async handler(args, ctx) {
			const actor = await resolveActingAdminPerson(ctx)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageTransferDryRunJob',
				async () => {
					const { instanceId, fromOrgId, toOrgId, packageIds } = args
					if (instanceId) {
						if (
							fromOrgId ||
							toOrgId ||
							packageIds ||
							args.files ||
							args.subscriptionRepoints ||
							args.dependencyRewrites ||
							args.enablements ||
							args.sourceReferenceCursor ||
							args.credentialIds ||
							args.credentialUseCursor
						)
							throw new McpCallerError('Poll by instanceId alone.')
						const status = await readDryRunJob(
							ctx.env,
							actor.stableUserId,
							instanceId,
						)
						return {
							instance_id: instanceId,
							status: status.status,
							result: status.output ?? null,
							error: status.error ? 'The dry-run workflow failed.' : null,
						}
					}
					if (
						!fromOrgId ||
						!toOrgId ||
						(!packageIds && !args.files) ||
						fromOrgId === toOrgId
					)
						throw new McpCallerError(
							'Start with two distinct org IDs and a package or Files selection.',
						)
					const owned = await Promise.all([
						ownsOrg(ctx.env.APP_DB, fromOrgId, actor.stableUserId),
						ownsOrg(ctx.env.APP_DB, toOrgId, actor.stableUserId),
					])
					if (!owned.every(Boolean))
						throw new McpCallerError('The acting admin must own both orgs.')
					if (args.credentialUseCursor && !args.credentialIds)
						throw new McpCallerError(
							'credentialUseCursor needs the credentialIds it scans for.',
						)
					const id = `${await packageTransferDryRunIdPrefix(actor.stableUserId)}${crypto.randomUUID()}`
					await orgTransferWorkflows(ctx.env).create({
						id,
						params: {
							dryRun: true,
							actor: { userId: actor.stableUserId, username: actor.username },
							baseUrl: getAppBaseUrl({
								env: ctx.env,
								requestUrl: ctx.callerContext.baseUrl,
							}),
							fromOrgId,
							toOrgId,
							packageIds: [...new Set(packageIds ?? [])],
							...(args.files && { files: args.files }),
							...(args.credentialIds
								? { credentialIds: [...new Set(args.credentialIds)] }
								: {}),
							subscriptionRepoints: args.subscriptionRepoints,
							dependencyRewrites: args.dependencyRewrites,
							enablements: args.enablements ?? 'move',
							sourceReferenceCursor: args.sourceReferenceCursor,
							credentialUseCursor: args.credentialUseCursor,
						},
					})
					return {
						instance_id: id,
						status: 'queued',
						result: null,
						error: null,
					}
				},
			)
		},
	},
)
