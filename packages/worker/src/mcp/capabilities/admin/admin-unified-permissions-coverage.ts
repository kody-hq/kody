import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	activateVerifiedUnifiedPermissionCoverage,
	readUnifiedPermissionCoverage,
} from '#worker/orgs/unified-permission-coverage.ts'
import { adminMutationCapabilityAccess } from './admin-shared.ts'

export const adminUnifiedPermissionsCoverageCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		contextRuns: 'deny',
		name: 'adminUnifiedPermissionsCoverage',
		description:
			'Read unified-permission coverage counts or activate the verified model for one org or all verified orgs.',
		keywords: ['admin', 'permission', 'backfill', 'coverage', 'activate'],
		inputSchema: z.discriminatedUnion('action', [
			z
				.object({
					action: z.literal('status'),
					orgId: z.string().min(1).optional(),
				})
				.strict(),
			z
				.object({ action: z.literal('activate'), orgId: z.string().min(1) })
				.strict(),
			z.object({ action: z.literal('activate_all_verified') }).strict(),
		]),
		outputSchema: z.union([
			z.object({
				total: z.number(),
				verified: z.number(),
				activated: z.number(),
				legacy: z.number(),
				preflight: z
					.object({
						observedGranted: z.number(),
						configuredUnobserved: z.number(),
						memberAffectedAutomations: z.number(),
						unverifiedAutomations: z.number(),
						unresolved: z.number(),
					})
					.nullable(),
			}),
			z.object({ activated: z.number() }),
		]),
		async handler(args, ctx) {
			const db = ctx.env.APP_DB
			if (args.action === 'status')
				return readUnifiedPermissionCoverage({ db, orgId: args.orgId })
			const request = requireMcpRequest(ctx.callerContext)
			if (
				!request.actor ||
				request.credential.profileId ||
				request.credential.scopes !== null ||
				!['session', 'mcp-oauth', 'cli'].includes(request.credential.kind)
			) {
				throw new Error(
					'An interactive unscoped site admin is required to activate coverage.',
				)
			}
			return activateVerifiedUnifiedPermissionCoverage({
				db,
				orgId: args.action === 'activate' ? args.orgId : undefined,
			})
		},
	},
)
