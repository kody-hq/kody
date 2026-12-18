import { z } from 'zod'
import { requireInteractiveMcpCaller } from '../meta/require-interactive-caller.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import {
	bindBuildProvider,
	listBuildProviderBindings,
	maxBuildProviderPriority,
	requireBuildProviderOwner,
	unbindBuildProvider,
} from '#worker/publish-offload/build-provider-admin.ts'
import { defineDomainCapability } from '../define-domain-capability.ts'
import { capabilityDomainNames } from '../domain-metadata.ts'
import { requireMcpRequest } from '../meta/require-user.ts'
import type { CapabilityContext } from '../types.ts'

async function owner(ctx: CapabilityContext) {
	requireInteractiveMcpCaller(
		ctx.callerContext,
		'Manage builders in an interactive session outside package code.',
	)
	return requireBuildProviderOwner({
		env: ctx.env,
		request: requireMcpRequest(ctx.callerContext),
	})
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
	.max(maxBuildProviderPriority)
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
			return bindBuildProvider({
				env: ctx.env,
				baseUrl: ctx.callerContext.baseUrl,
				audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
				orgId,
				personId,
				providerPackageId: args.provider_package_id,
				providerCommit: args.provider_commit,
				targetPackageId: args.target_package_id ?? '',
				priority: args.priority ?? 0,
				approveExecutableBuilds: args.approve_executable_builds,
			})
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
				.max(maxBuildProviderPriority)
				.optional()
				.describe('Omit to remove all providers for this target.'),
		}),
		outputSchema: z.object({ removed: z.boolean() }),
		async handler(args, ctx) {
			const { orgId } = await owner(ctx)
			return unbindBuildProvider({
				db: ctx.env.APP_DB,
				audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
				orgId,
				targetPackageId: args.target_package_id ?? '',
				priority: args.priority ?? null,
			})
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
			return {
				bindings: (await listBuildProviderBindings(ctx.env.APP_DB, orgId)).map(
					({ approval_id: _approvalId, ...row }) => row,
				),
			}
		},
	},
)
