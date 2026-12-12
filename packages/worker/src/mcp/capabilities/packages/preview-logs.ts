import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireInteractiveMcpCaller } from '#mcp/capabilities/meta/require-interactive-caller.ts'
import {
	previewLogsResultSchema,
	previewLogsSchema,
	readPreviewLogs,
} from '#worker/package-previews/logs.ts'

export const packagePreviewLogsCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewLogs',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'Read recent completed run logs for one hosted package preview.',
		keywords: ['preview', 'logs', 'run'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: previewLogsSchema,
		outputSchema: previewLogsResultSchema,
		handler(args, { env, callerContext }) {
			requireInteractiveMcpCaller(
				callerContext,
				'Preview logs require an interactive caller.',
			)
			return readPreviewLogs(
				{ env, request: callerContext.request ?? null },
				args,
			)
		},
	},
)
