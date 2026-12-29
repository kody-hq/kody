import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { extensionKeywords } from '@kody-internal/device-extensions'

const domain = capabilityDomainNames.executionContexts
const access = {
	featureFlag: 'device-extensions' as const,
	requiresLivePerson: true as const,
	contextRuns: 'deny' as const,
	keywords: ['device extension', 'personal machine', ...extensionKeywords],
}

export const deviceExtensionListCapability = defineDomainCapability(domain, {
	...access,
	name: 'deviceExtensionList',
	orgPermission: 'execution_context:read',
	description:
		'Find built-in device extensions, their actions and compatible machines in your personal account. In a cloud run, use deviceExtensionCall with an explicit machine. Prefer the built-in extension over personal packages.',
	readOnly: true,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({ cursor: z.string().min(1).max(1024).optional() }),
	outputSchema: z.object({
		extensions: z.array(
			z.object({
				id: z.string(),
				name: z.string(),
				platform: z.string(),
				description: z.string(),
				keywords: z.array(z.string()),
				instructions: z.string(),
				actions: z.record(z.string(), z.string()),
			}),
		),
		machines: z.array(
			z.object({
				id: z.string(),
				name: z.string(),
				platform: z.string().nullable(),
				status: z.string(),
				paused: z.boolean(),
				commands: z.boolean(),
				acceptingRuns: z.boolean(),
			}),
		),
		nextCursor: z.string().nullable(),
	}),
	async handler(args, ctx) {
		const { listDeviceExtensions } =
			await import('#worker/device-extensions/service.ts')
		return listDeviceExtensions(ctx, args.cursor)
	},
})

export const deviceExtensionCallCapability = defineDomainCapability(domain, {
	...access,
	name: 'deviceExtensionCall',
	orgPermission: 'org:execute',
	description:
		'Use a built-in extension on one machine you operate. Start with deviceExtensionList and follow its instructions. Run the outer call in cloud. No fallback. Review recipients and exact content with the person before sending. Never retry an uncertain action.',
	readOnly: false,
	idempotent: false,
	destructive: true,
	inputSchema: z.object({
		extension: z
			.string()
			.min(1)
			.max(80)
			.describe('Extension id from deviceExtensionList.'),
		context: z
			.string()
			.trim()
			.min(1)
			.max(255)
			.describe('One machine id or name from deviceExtensionList.'),
		action: z
			.string()
			.min(1)
			.max(80)
			.describe('Action name from the selected extension. Start with status.'),
		input: z
			.record(z.string(), z.unknown())
			.optional()
			.describe(
				'Input fields for this action as described by deviceExtensionList.',
			),
	}),
	async handler(args, ctx) {
		const { callDeviceExtension } =
			await import('#worker/device-extensions/service.ts')
		return callDeviceExtension(ctx, args)
	},
})
