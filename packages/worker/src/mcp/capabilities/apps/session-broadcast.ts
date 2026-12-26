import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requirePackageRealtimeContext,
	sessionBroadcastInputSchema,
	sessionBroadcastOutputSchema,
} from './shared.ts'

export const sessionBroadcastCapability = defineDomainCapability(
	capabilityDomainNames.apps,
	{
		name: 'sessionBroadcast',
		contextRuns: 'allow',
		orgPermission: 'app:execute',
		description:
			'Broadcast a realtime websocket event to connected package app sessions, optionally scoped by facet or topic.',
		keywords: ['apps', 'websocket', 'realtime', 'session', 'broadcast'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: sessionBroadcastInputSchema,
		outputSchema: sessionBroadcastOutputSchema,
		async handler(args, ctx) {
			const realtime = await requirePackageRealtimeContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				permission: 'app:execute',
				explicitPackageId: args.package_id,
			})
			const result = await realtime.realtime.broadcast({
				data: args.data,
				topic: args.topic ?? null,
				facet: args.facet ?? null,
			})
			return {
				delivered_count: result.deliveredCount,
				session_ids: result.sessionIds,
			}
		},
	},
)
