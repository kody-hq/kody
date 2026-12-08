import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	packageCopyFindingCodes,
	runPackageCopy,
} from '#worker/org-copy/package-copy.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const copySelection = z.object({
	fromOrgId: z.string().trim().min(1),
	toOrgId: z.string().trim().min(1),
	packageId: z.string().trim().min(1),
	targetName: z
		.string()
		.trim()
		.min(1)
		.optional()
		.describe(
			'Target package name leaf or scoped name. Defaults to the source leaf in the target scope.',
		),
})

export const adminPackageCopyCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPackageCopy',
		contextRuns: 'deny',
		description:
			'Admin-only: copy the published revision of a readable package to a new private, unlisted, non-serving package in another organization. Requires permission to create a target package. Dry-run reviews conflicts and skipped resources; apply requires the reviewed fingerprint. Nothing is activated. The target owner reviews the copy and publishes separately.',
		keywords: ['admin', 'copy', 'organization', 'package'],
		inputSchema: z.discriminatedUnion('mode', [
			copySelection.extend({ mode: z.literal('dry-run') }),
			copySelection.extend({
				mode: z.literal('apply'),
				expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
			}),
		]),
		outputSchema: z.object({
			outcome: z.enum(['planned', 'refused', 'applied']),
			from_org_id: z.string(),
			to_org_id: z.string(),
			source_package_id: z.string(),
			source_revision: z.string().nullable(),
			target_name: z.string().nullable(),
			fingerprint: z.string(),
			created_package_id: z.string().nullable(),
			notice: z.string(),
			next_action: z.string(),
			findings: z.array(
				z.object({
					code: z.enum(packageCopyFindingCodes),
					message: z.string(),
				}),
			),
			skipped: z
				.object({
					grants: z.number(),
					credential_secret_bindings: z.number(),
					oauth_connections: z.number(),
					package_storage_kv: z.object({
						registered_buckets: z.number(),
						notice: z.string(),
					}),
					jobs: z.object({
						records: z.number(),
						declared: z.array(z.string()),
					}),
					triggers: z.object({
						enablements: z.number(),
						declared_subscriptions: z.array(z.string()),
					}),
					webhooks: z.object({
						endpoints: z.number(),
						declared: z.array(z.string()),
					}),
				})
				.nullable(),
		}),
		async handler(args, ctx) {
			const request = requireMcpRequest(ctx.callerContext)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageCopy',
				() => runPackageCopy({ ...args, env: ctx.env, request }),
				{
					resultOf: (result) =>
						result.outcome === 'refused' ? 'failure' : 'success',
				},
			)
		},
	},
)
