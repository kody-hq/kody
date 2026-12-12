import { filesTransferSelectionSchema } from '#worker/org-transfer/files-plan.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { credentialSourceUsageDryRunRefusals } from '#worker/package-transfer/credentials.ts'
import { runPackageTransfer } from '#worker/package-transfer/run.ts'
import {
	orgTransferApplyInstanceId,
	orgTransferWorkflows,
	type OrgTransferApplyPayload,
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
import {
	dependencyRewritesInput,
	enablementTransferModeSchema,
	ownsOrg,
	packageTransferDetailsSchema,
	packageTransferTimingsSchema,
	subscriptionRepointsInput,
	verifyCompletedDryRunJob,
} from './admin-package-transfer.ts'

const packageOnlyTransferHint =
	'credentialIds must contain at least one ID. For package-only transfers, use adminPackageTransfer or adminPackageTransferDryRunJob.'

export const adminCredentialTransferCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminCredentialTransfer',
		contextRuns: 'deny',
		description:
			"Admin-only: move selected credentials (org-level Keys, URLs, logins, signing keys and platform OAuth connections) from one org to another without re-entering the value; the acting admin must own both orgs (a personal org's owner owns its personal credentials). A personal credential becomes org-owned in the target; org to org works too, and moving back into the personal org is the reverse. Secrets and OAuth grants never leave Kody. Apply re-seals them in the worker and retains the connection's provider account and scopes, without reconnecting. Only the personal credential's actual owner can transfer it. The credential keeps its id, kind, provider, host approvals, capabilities, allowed packages and fill placement exactly (dry-run lists them); local reads and raw signing reset to off. Optional packageIds move packages in the same atomic batch (as adminPackageTransfer, with its subscriptionRepoints, dependencyRewrites and enablements), and their credential_mappings to a moved credential move with them. dry-run lists everything left in the source that still uses each credential (mappings, member grants, personal org grants, app grants, webhooks, secret providers, and packages whose code or needs reach it, including through imported packages) and refuses while any remain, plus target name clashes; packages whose use cannot be read are listed as unknown. Not moved: BYO OAuth connections, personal connections pinned to an external OAuth app, MCP servers, package-scoped Keys, or vault-backed secrets. Use full org transfer for the OAuth app or reconnect in the target. A batch too large to stage within the synchronous dry-run budget runs as adminPackageTransferDryRunJob with credentialIds; apply it here with dryRunJobId. apply needs the dry-run fingerprint: it checks the plan, then starts a workflow and returns outcome started with workflow.instance_id right away; poll adminOrgTransferApplyStatus. The workflow scans the source in durable pages (no time limit), rechecks packages that changed since their page, and only then holds both orgs' write leases, writes an R2 backup, switches ownership in one D1 batch, and writes org audit events on both orgs. Audited.",
		keywords: [
			'admin',
			'credential',
			'secret',
			'transfer',
			'move credential',
			'org',
		],
		destructive: true,
		inputSchema: z.object({
			subscriptionRepoints: subscriptionRepointsInput,
			dependencyRewrites: dependencyRewritesInput,
			enablements: enablementTransferModeSchema
				.optional()
				.describe(
					"As adminPackageTransfer: defaults to move; leave keeps the moved packages' non-webhook enablements off in the source. Use the same option for dry-run and apply.",
				),
			dryRunJobId: z
				.string()
				.min(1)
				.optional()
				.describe(
					'apply only: a completed adminPackageTransferDryRunJob instance run with these credentialIds. Apply reuses its staged releases; pass the job fingerprint and the same selection and options.',
				),
			fromOrgId: z.string().min(1).describe('Source org id (orgs.id).'),
			toOrgId: z.string().min(1).describe('Target org id (orgs.id).'),
			files: filesTransferSelectionSchema.optional(),
			credentialIds: z
				.array(z.string().min(1), {
					error: (issue) =>
						issue.input === undefined ? packageOnlyTransferHint : undefined,
				})
				.min(1, packageOnlyTransferHint)
				.max(20)
				.describe(
					'Credential ids (secret_entries.id or user_integrations.id) to move together.',
				),
			packageIds: z
				.array(z.string().min(1))
				.max(100)
				.default([])
				.describe(
					'Saved package ids to move in the same batch, so packages that use the credentials keep them.',
				),
			mode: z
				.enum(['dry-run', 'apply'])
				.describe('dry-run writes nothing; apply moves.'),
			expectedFingerprint: z
				.string()
				.min(1)
				.optional()
				.describe(
					'The fingerprint from a reviewed dry-run. apply refuses (plan_drifted) if the plan changed since.',
				),
			credentialUseCursor: z
				.string()
				.min(1)
				.optional()
				.describe(
					'dry-run only: credential_use_scan.next_cursor from an earlier dry run, to scan the next page of source packages for use of the credentials. The fingerprint does not depend on it.',
				),
		}),
		outputSchema: z.union([
			orgTransferOutputSchema.extend({
				scope: packageTransferDetailsSchema,
				timings: packageTransferTimingsSchema,
				workflow: z
					.object({
						instance_id: z.string(),
						status_capability: z.literal('adminOrgTransferApplyStatus'),
					})
					.nullable()
					.describe(
						'apply only: the started workflow instance (outcome started). Poll adminOrgTransferApplyStatus({ instanceId }) until it is complete or errored; its output says applied or refused, with the same refusal codes as a dry run.',
					),
				credential_use_scan: z
					.object({
						scanned: z.number().int().nonnegative(),
						next_cursor: z.string().nullable(),
						source_users: z.array(
							z.object({
								credential: z.string(),
								kind: z.string(),
								subject: z.string(),
							}),
						),
						unknown: z.array(
							z.object({ package: z.string(), reason: z.string() }),
						),
					})
					.nullable()
					.describe(
						'dry-run only, outside the fingerprint: a budget-bound page of the scan of packages that stay in the source for code that names or auto-resolves a moved credential, including through imports. Uses are also blockers. When next_cursor is set, dry-run again with credentialUseCursor until it is null. The apply workflow rescans every page itself and ends refused (credential_used_in_source, credential_use_unknown, credential_use_unscanned) on any use, unknown, or unfinished scan.',
					),
			}),
			z.object({
				mode: z.literal('apply'),
				outcome: z.literal('started'),
				applied: z.literal(false),
				fingerprint: z.string(),
				workflow: z.object({
					instance_id: z.string(),
					status_capability: z.literal('adminOrgTransferApplyStatus'),
				}),
			}),
		]),
		async handler(args, ctx) {
			const admin = await resolveActingAdminPerson(ctx)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminCredentialTransfer',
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
							'adminCredentialTransfer needs you to own the credential (Owner of its org) and be Owner of the target org.',
						)
					}
					const baseUrl = getAppBaseUrl({
						env: ctx.env,
						requestUrl: ctx.callerContext.baseUrl,
					})
					const actor = {
						userId: admin.stableUserId,
						username: admin.username,
					}
					const packageIds = [...new Set(args.packageIds)]
					const credentialIds = [...new Set(args.credentialIds)]
					const options = {
						subscriptionRepoints: args.subscriptionRepoints,
						dependencyRewrites: args.dependencyRewrites,
						enablements: args.enablements,
					}
					if (args.files && (args.mode !== 'apply' || !args.dryRunJobId))
						throw new McpCallerError(
							'Files transfers need a completed background dry run. Use adminPackageTransferDryRunJob.',
						)
					if (args.mode === 'apply') {
						const expectedFingerprint = args.expectedFingerprint
						if (!expectedFingerprint) {
							throw new McpCallerError(
								'apply needs expectedFingerprint from a reviewed dry-run.',
							)
						}
						const reviewedFiles = args.dryRunJobId
							? await verifyCompletedDryRunJob(ctx.env, admin.stableUserId, {
									dryRunJobId: args.dryRunJobId,
									expectedFingerprint: args.expectedFingerprint,
									enablements: args.enablements,
									files: args.files,
								})
							: undefined
						const start = async () => {
							const payload: OrgTransferApplyPayload = {
								actor,
								baseUrl,
								fromOrgId: args.fromOrgId,
								toOrgId: args.toOrgId,
								packageIds,
								...options,
								credentialIds,
								expectedFingerprint,
								...(reviewedFiles && { reviewedFiles }),
								...(args.dryRunJobId ? { dryRunJobId: args.dryRunJobId } : {}),
							}
							const instanceId = orgTransferApplyInstanceId()
							await orgTransferWorkflows(ctx.env).create({
								id: instanceId,
								params: payload,
							})
							return {
								mode: 'apply' as const,
								outcome: 'started' as const,
								applied: false as const,
								fingerprint: payload.expectedFingerprint,
								workflow: {
									instance_id: instanceId,
									status_capability: 'adminOrgTransferApplyStatus' as const,
								},
							}
						}
						if (!reviewedFiles) return start()
						// The whole-source credential-use scan has no time limit in a
						// workflow; this request only checks the plan and starts it.
						const planned = await runPackageTransfer({
							env: ctx.env,
							baseUrl,
							actor,
							fromOrgId: args.fromOrgId,
							toOrgId: args.toOrgId,
							packageIds,
							...options,
							credentialIds,
							mode: 'dry-run',
							expectedFingerprint:
								reviewedFiles?.packageFingerprint ?? args.expectedFingerprint,
							dryRunJobId: args.dryRunJobId,
							skipScans: true,
						})
						const plannedOutput = orgTransferResultOutput(planned)
						const base = {
							...plannedOutput,
							...(reviewedFiles && { fingerprint: args.expectedFingerprint }),
							timings: planned.timings,
							mode: 'apply' as const,
							scope: packageTransferDetailsSchema.parse(plannedOutput.scope),
							credential_use_scan: null,
						}
						if (planned.refusals.length > 0) {
							return { ...base, outcome: 'refused' as const, workflow: null }
						}
						return { ...base, ...(await start()) }
					}
					if (args.dryRunJobId)
						throw new McpCallerError('dryRunJobId is only valid for apply.')
					const result = await runPackageTransfer({
						env: ctx.env,
						baseUrl,
						actor,
						fromOrgId: args.fromOrgId,
						toOrgId: args.toOrgId,
						packageIds,
						...options,
						credentialIds,
						mode: args.mode,
						expectedFingerprint: args.expectedFingerprint,
						credentialUseCursor: args.credentialUseCursor,
					})
					const output = orgTransferResultOutput(result)
					const usage = result.credentialUseScan
					const scanRefusals = usage
						? credentialSourceUsageDryRunRefusals(
								usage,
								result.summary.from.slug,
								args.credentialUseCursor ?? null,
							)
						: []
					return {
						...output,
						timings: result.timings,
						outcome:
							scanRefusals.length > 0 ? ('refused' as const) : output.outcome,
						blockers: [...output.blockers, ...(usage?.blockers ?? [])],
						refusals: [...output.refusals, ...scanRefusals],
						warnings: [
							...output.warnings,
							...(result.credentialUse?.warnings ?? []),
							...(usage?.warnings ?? []),
							...(result.sourceReferenceScan?.warnings ?? []),
						],
						scope: packageTransferDetailsSchema.parse({
							...output.scope,
							...(result.credentialUse
								? { credential_use: result.credentialUse.uses }
								: {}),
						}),
						credential_use_scan: usage && {
							scanned: usage.scanned,
							next_cursor: usage.next_cursor,
							source_users: usage.source_users,
							unknown: usage.unknown,
						},
						workflow: null,
					}
				},
				{
					resultOf: (result) =>
						result.outcome === 'refused' || result.outcome === 'failed'
							? 'failure'
							: 'success',
					successReason: (result) =>
						'scope' in result
							? `mode=${result.mode};outcome=${result.outcome};${result.failure ? `failed_step=${result.failure.failed_step};` : ''}fingerprint=${result.fingerprint};from=${result.from.id};to=${result.to.id};credentials=${result.scope.credential_transfer?.credential_ids.join(',') ?? ''};packages=${result.scope.package_ids.join(',')};mappings_moved=${result.scope.credential_transfer?.mappings_moved.length ?? 0};blockers=${result.blockers.length};refusals=${result.refusals.map((finding) => finding.code).join(',')};backup=${result.backup_key ?? 'none'}`
							: `mode=apply;outcome=started;fingerprint=${result.fingerprint};from=${args.fromOrgId};to=${args.toOrgId};credentials=${args.credentialIds.join(',')};packages=${args.packageIds.join(',')};workflow=${result.workflow.instance_id}`,
				},
			)
		},
	},
)
