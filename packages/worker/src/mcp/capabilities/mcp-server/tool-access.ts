import { mcpServerDomainId } from '#worker/mcp-client/mcp-domain-id.ts'
import type { McpServerRef } from '@kody-internal/shared/mcp-servers.ts'
import { readMcpToolAnnotationHints } from '../synthesized-domain.ts'
import type { PackageAppCapabilityAccess } from '../package-app-access.ts'

export function mcpServerToolAccess(ref: McpServerRef, annotations: unknown) {
	return {
		domain: mcpServerDomainId(ref),
		...readMcpToolAnnotationHints(annotations),
		contextRuns: 'allow',
	} satisfies PackageAppCapabilityAccess & {
		idempotent: boolean
		destructive: boolean
	}
}
