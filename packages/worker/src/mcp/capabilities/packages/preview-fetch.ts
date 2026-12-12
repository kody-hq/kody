import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireInteractiveMcpCaller } from '#mcp/capabilities/meta/require-interactive-caller.ts'
import {
	fetchPackagePreview,
	previewFetchSchema,
} from '#worker/package-previews/fetch.ts'

export const packagePreviewFetchCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewFetch',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'Make a request to the sealed app for one hosted preview. Returns redirects without following them.',
		keywords: ['preview', 'fetch', 'http', 'test'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: previewFetchSchema,
		outputSchema: z.object({
			status: z.number().int(),
			headers: z.record(z.string(), z.string()),
			body: z.string(),
			body_encoding: z.enum(['text', 'base64']),
			truncated: z.boolean(),
			url: z.string(),
		}),
		handler(args, { env, callerContext }) {
			requireInteractiveMcpCaller(
				callerContext,
				'Preview fetch requires an interactive caller.',
			)
			return fetchPackagePreview(env, callerContext.request ?? null, args)
		},
	},
)
