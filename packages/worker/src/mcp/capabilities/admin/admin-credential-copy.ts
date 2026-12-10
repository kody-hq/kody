import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	credentialCopyFindingCodes,
	credentialCopyReconnectCodes,
	runCredentialCopy,
} from '#worker/org-copy/credential-copy.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const copySelection = z.object({
	fromOrgId: z.string().trim().min(1),
	toOrgId: z.string().trim().min(1),
	credentialIds: z.array(z.string().trim().min(1)).min(1).max(20),
})

export const adminCredentialCopyCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminCredentialCopy',
		contextRuns: 'deny',
		description:
			'Site admins who are owners or admins of the source organization and can create credentials in the target can copy stored org-level credentials as independent records. Only the owner can copy from their private vault. Dry-run lists copies, conflicts, connections that need reconnecting, and allowed package IDs omitted because they do not exist in the target. Apply requires the dry-run fingerprint. Values are never returned and source grants are not copied. Audited in both organizations.',
		keywords: ['admin', 'credential', 'secret', 'copy', 'org', 'reveal'],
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
			fingerprint: z.string(),
			access: z.string(),
			creates: z.array(
				z.object({
					source_id: z.string(),
					name: z.string(),
					kind: z.string(),
					expires_at: z.string().nullable(),
					allowed_package_ids: z.array(z.string()),
					skipped_allowed_package_ids: z.array(z.string()),
				}),
			),
			reconnect: z.array(
				z.object({
					source_id: z.string(),
					name: z.string(),
					code: z.enum(credentialCopyReconnectCodes),
					message: z.string(),
				}),
			),
			findings: z.array(
				z.object({
					code: z.enum(credentialCopyFindingCodes),
					source_id: z.string().optional(),
					name: z.string().optional(),
					message: z.string(),
					skipped_allowed_package_ids: z.array(z.string()).optional(),
				}),
			),
			created: z.array(
				z.object({ source_id: z.string(), target_id: z.string() }),
			),
			warnings: z.array(z.string()),
		}),
		async handler(args, ctx) {
			const request = requireMcpRequest(ctx.callerContext)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminCredentialCopy',
				() => runCredentialCopy({ ...args, env: ctx.env, request }),
				{
					resultOf: (result) =>
						result.outcome === 'refused' ? 'failure' : 'success',
				},
			)
		},
	},
)
