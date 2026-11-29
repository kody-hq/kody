// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { listActiveAccountWriteLeases } from '#worker/account/deletion-state.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminCapabilityAccess,
	adminStableOwnerId,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminAccountWriteLeaseListCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminAccountWriteLeaseList',
		contextRuns: 'deny',
		description:
			'Inspect account write leases before manual repair. Leases lapse 2 minutes after their last renewal. Admin-only.',
		keywords: ['admin', 'account', 'deletion', 'lease', 'repair'],
		inputSchema: z.object({
			stable_user_id: z.string().min(1),
		}),
		outputSchema: z.object({
			leases: z.array(
				z.object({
					token: z.string(),
					holder: z.string(),
					acquired_at: z.string(),
				}),
			),
		}),
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminAccountWriteLeaseList',
					Effect.gen(function* () {
						return {
							leases: yield* legacy('listActiveAccountWriteLeases', () =>
								listActiveAccountWriteLeases(
									ctx.env,
									adminStableOwnerId(args.stable_user_id),
								),
							),
						}
					}),
				),
			)
		},
	},
)
