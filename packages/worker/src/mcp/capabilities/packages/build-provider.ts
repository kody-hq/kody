import { getSecretAuthorityScope } from '#worker/secrets/secret-authority.ts'
import { z } from 'zod'
import { requireInteractiveMcpCaller } from '../meta/require-interactive-caller.ts'
import {
	isAuthorizedOwner,
	isLivePersonRequest,
} from '#worker/authorization/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	orgAuditWriterFromCaller,
	runAppDbBatchWithOrgAudit,
} from '#worker/orgs/org-audit.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { buildProvidersEnabled } from '#worker/publish-offload/flag.ts'
import {
	loadBuildProvider,
	type BuildBinding,
} from '#worker/publish-offload/provider-binding.ts'
import { defineDomainCapability } from '../define-domain-capability.ts'
import { capabilityDomainNames } from '../domain-metadata.ts'
import { requireMcpRequest } from '../meta/require-user.ts'
import type { CapabilityContext } from '../types.ts'

async function owner(ctx: CapabilityContext) {
	requireInteractiveMcpCaller(
		ctx.callerContext,
		'Manage builders in an interactive session outside package code.',
	)
	const request = requireMcpRequest(ctx.callerContext)
	const actor = request.actor
	if (
		!actor ||
		getSecretAuthorityScope()?.currentPackageId ||
		request.credential.profileId ||
		request.attribution.kind !== 'user' ||
		!isLivePersonRequest(request) ||
		!(await isAuthorizedOwner({ env: ctx.env, request }, 'org:write'))
	)
		throw new McpCallerError(
			'Only a signed-in org owner can manage build providers.',
		)

	if (
		!(await buildProvidersEnabled(ctx.env.APP_DB, actor.userId, request.org.id))
	)
		throw new McpCallerError('Build providers are disabled.')
	return { orgId: request.org.id, personId: actor.userId }
}

const common = {
	requiresLivePerson: true,
	contextRuns: 'deny',
	orgPermission: 'org:write',
	keywords: ['build', 'provider', 'ci'] as Array<string>,
	idempotent: true,
} as const
const target = z
	.string()
	.trim()
	.min(1)
	.optional()
	.describe('App package ID. Omit for the org default.')
const priority = z
	.number()
	.int()
	.min(0)
	.max(7)
	.describe(
		'Try lower numbers first. Binding replaces the provider at that priority.',
	)
const binding = z.object({
	priority,
	target_package_id: z.string(),
	provider_id: z.string(),
	provider_package_id: z.string(),
	provider_commit: z.string(),
	approved_by_user_id: z.string(),
	approved_at: z.string(),
})

export const buildProviderBindCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		...common,
		name: 'buildProviderBind',
		readOnly: false,
		destructive: false,
		description:
			'Approve a published build provider revision for one app or as the org default. Only an org owner can bind it. A builder receives a temporary upload ticket and can supply both executable code and the files that go live.',
		inputSchema: z.object({
			approve_executable_builds: z
				.literal(true)
				.describe(
					'Explicitly trust this provider and its runners to supply executable server code as well as public files for the selected apps.',
				),
			priority: priority.optional(),
			provider_package_id: z.string().trim().min(1),
			target_package_id: target,
			provider_commit: z
				.string()
				.trim()
				.min(1)
				.describe('The exact published provider commit reviewed by the owner.'),
		}),
		outputSchema: binding,
		async handler(args, ctx) {
			const { orgId, personId } = await owner(ctx)
			const db = ctx.env.APP_DB
			const targetId = args.target_package_id ?? ''
			if (
				targetId &&
				(targetId === args.provider_package_id ||
					!(await getSavedPackageById(db, {
						userId: orgId,
						packageId: targetId,
					})))
			)
				throw new McpCallerError('Choose another app in this org.')
			const { provider, commit } = await loadBuildProvider(
				ctx.env,
				ctx.callerContext.baseUrl,
				orgId,
				args.provider_package_id,
			)
			if (commit !== args.provider_commit)
				throw new McpCallerError(
					'Review the currently published provider commit before enabling it.',
				)
			const approvedAt = new Date().toISOString()
			const row = {
				priority: args.priority ?? 0,
				target_package_id: targetId,
				provider_id: provider,
				provider_package_id: args.provider_package_id,
				provider_commit: commit,
				approved_by_user_id: personId,
				approved_at: approvedAt,
			}
			await runAppDbBatchWithOrgAudit({
				appDb: db,
				audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
				statements: [
					db
						.prepare(`INSERT INTO build_provider_bindings (org_id,target_package_id,provider_id,provider_package_id,provider_commit,approved_by_user_id,approved_at,priority)
 VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(org_id,target_package_id,priority) DO UPDATE SET provider_id=excluded.provider_id,provider_package_id=excluded.provider_package_id,provider_commit=excluded.provider_commit,approved_by_user_id=excluded.approved_by_user_id,approved_at=excluded.approved_at,approval_id=lower(hex(randomblob(16)))`)
						.bind(
							orgId,
							targetId,
							provider,
							args.provider_package_id,
							commit,
							personId,
							approvedAt,
							row.priority,
						),
				],
				event: {
					orgId,
					action: 'build_provider.bind',
					details: {
						...row,
						approve_executable_builds: args.approve_executable_builds,
					},
				},
			})
			return row
		},
	},
)
export const buildProviderUnbindCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		...common,
		name: 'buildProviderUnbind',
		readOnly: false,
		destructive: true,
		description:
			'Remove a build provider binding. Removing an app override restores the org default.',
		inputSchema: z.object({
			target_package_id: target,
			priority: z
				.number()
				.int()
				.min(0)
				.max(7)
				.optional()
				.describe('Omit to remove all providers for this target.'),
		}),
		outputSchema: z.object({ removed: z.boolean() }),
		async handler(args, ctx) {
			const { orgId } = await owner(ctx)
			const db = ctx.env.APP_DB
			const targetId = args.target_package_id ?? ''
			const { changed } = await runAppDbBatchWithOrgAudit({
				appDb: db,
				audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
				statements: [
					db
						.prepare(
							'DELETE FROM build_provider_bindings WHERE org_id=? AND target_package_id=? AND (? IS NULL OR priority=?)',
						)
						.bind(
							orgId,
							targetId,
							args.priority ?? null,
							args.priority ?? null,
						),
				],
				onlyIfChanged: true,
				event: {
					orgId,
					action: 'build_provider.unbind',
					details: {
						target_package_id: targetId,
						priority: args.priority ?? null,
					},
				},
			})
			return { removed: changed }
		},
	},
)
export const buildProviderListCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		...common,
		name: 'buildProviderList',
		readOnly: true,
		destructive: false,
		description:
			'List approved provider commits for this org. An empty target_package_id is the org default.',
		inputSchema: z.object({}),
		outputSchema: z.object({ bindings: z.array(binding) }),
		async handler(_args, ctx) {
			const { orgId } = await owner(ctx)
			const rows = await ctx.env.APP_DB.prepare(
				'SELECT priority,target_package_id,provider_id,provider_package_id,provider_commit,approved_by_user_id,approved_at FROM build_provider_bindings WHERE org_id=? ORDER BY target_package_id,priority',
			)
				.bind(orgId)
				.all<BuildBinding>()
			return { bindings: rows.results }
		},
	},
)
