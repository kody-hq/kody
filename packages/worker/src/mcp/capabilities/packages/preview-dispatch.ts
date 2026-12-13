import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireInteractiveMcpCaller } from '#mcp/capabilities/meta/require-interactive-caller.ts'
import { previewDispatchInputSchema } from '#worker/package-previews/dispatch-plan.ts'
import { dispatchPackagePreview } from '#worker/package-previews/dispatch.ts'

export const packagePreviewDispatchCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewDispatch',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'Invoke a sealed preview export or manually dispatch a job, webhook, or event to isolated preview storage.',
		keywords: ['preview', 'invoke', 'seed', 'job', 'webhook', 'emit'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: previewDispatchInputSchema,
		outputSchema: z.union([
			z.object({
				status: z.literal('dry_run'),
				handler: z.string(),
				artifact_digest: z.string(),
			}),
			z.object({ status: z.literal('accepted'), run_id: z.string() }),
			z.object({
				status: z.enum(['success', 'error']),
				run_id: z.string(),
				result: z.unknown().optional(),
			}),
		]),
		handler(args, { env, callerContext }) {
			requireInteractiveMcpCaller(
				callerContext,
				'Preview dispatch requires an interactive caller.',
			)
			return dispatchPackagePreview(env, callerContext.request ?? null, args)
		},
	},
)
