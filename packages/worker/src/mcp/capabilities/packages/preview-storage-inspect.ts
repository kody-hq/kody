import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireInteractiveMcpCaller } from '#mcp/capabilities/meta/require-interactive-caller.ts'
import {
	inspectPreviewStorage,
	previewStorageInspectSchema,
} from '#worker/package-previews/storage-inspect.ts'

export const packagePreviewStorageInspectCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewStorageInspect',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'List buckets for one hosted package preview, or inspect one page of KV entries from a bucket it owns. Does not read live package storage.',
		keywords: ['preview', 'storage', 'inspect', 'seed', 'kv'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: previewStorageInspectSchema,
		outputSchema: z.object({
			preview_id: z.string(),
			artifact_digest: z.string(),
			buckets: z.array(z.string()).optional(),
			bucket: z.string().optional(),
			entries: z
				.array(z.object({ key: z.string(), value: z.unknown() }))
				.optional(),
			estimatedBytes: z.number().optional(),
			truncated: z.boolean().optional(),
			nextStartAfter: z.string().nullable().optional(),
			pageSize: z.number().optional(),
		}),
		handler(args, { env, callerContext }) {
			requireInteractiveMcpCaller(
				callerContext,
				'Preview storage inspection requires an interactive caller.',
			)
			return inspectPreviewStorage(
				{ env, request: callerContext.request ?? null },
				args,
			)
		},
	},
)
