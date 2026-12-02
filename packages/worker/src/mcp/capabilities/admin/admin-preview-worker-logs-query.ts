import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	previewWorkerLogLevels,
	previewWorkerLogsLimitDefault,
	previewWorkerLogsLimitMax,
	previewWorkerLogsLimitMin,
	previewWorkerLogsMessageContainsMaxLength,
	previewWorkerLogsWindowMinutesDefault,
	previewWorkerLogsWindowMinutesMax,
	previewWorkerLogsWindowMinutesMin,
	previewWorkerScriptNamePattern,
	queryPreviewWorkerLogs,
} from '#worker/admin/preview-worker-logs.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const inputSchema = z.object({
	scriptName: z
		.string()
		.trim()
		.regex(
			previewWorkerScriptNamePattern,
			'scriptName must match ^kody-pr-\\d+$ (only PR preview Workers are allowed).',
		)
		.describe(
			'PR preview Worker script name, strictly matching ^kody-pr-\\d+$ (for example "kody-pr-5750"). Production and staging Workers are rejected.',
		),
	windowMinutes: z
		.number()
		.int()
		.min(previewWorkerLogsWindowMinutesMin)
		.max(previewWorkerLogsWindowMinutesMax)
		.optional()
		.describe(
			`Lookback window in minutes ending now (default ${previewWorkerLogsWindowMinutesDefault}, max ${previewWorkerLogsWindowMinutesMax}).`,
		),
	limit: z
		.number()
		.int()
		.min(previewWorkerLogsLimitMin)
		.max(previewWorkerLogsLimitMax)
		.optional()
		.describe(
			`Maximum log events to return (default ${previewWorkerLogsLimitDefault}, max ${previewWorkerLogsLimitMax}).`,
		),
	messageContains: z
		.string()
		.trim()
		.min(1)
		.max(previewWorkerLogsMessageContainsMaxLength)
		.optional()
		.describe(
			'Optional substring filter on $metadata.message (case-sensitive; for example "handled_error").',
		),
	level: z
		.enum(previewWorkerLogLevels)
		.optional()
		.describe('Optional log level filter (debug, info, log, warn, error).'),
})

const logEventSchema = z.object({
	timestamp: z.string().nullable(),
	level: z.string().nullable(),
	message: z.string(),
	requestId: z.string().nullable(),
	outcome: z.string().nullable(),
	statusCode: z.number().nullable(),
})

const outputSchema = z.object({
	ok: z.boolean(),
	configured: z.boolean(),
	error: z.string().nullable(),
	scriptName: z.string(),
	window: z.object({
		from: z.string(),
		to: z.string(),
	}),
	totalReturned: z.number().int().nonnegative(),
	truncated: z.boolean(),
	events: z.array(logEventSchema),
})

export const adminPreviewWorkerLogsQueryCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPreviewWorkerLogsQuery',
		contextRuns: 'deny',
		description:
			'Read-only query of recent Cloudflare Workers Observability logs for a PR preview Worker (strictly matching ^kody-pr-\\d+$). Bounded time window and result count. Fails closed when CLOUDFLARE_OBSERVABILITY_READ_TOKEN is not configured. Writes nothing.',
		keywords: [
			'admin',
			'preview',
			'worker',
			'logs',
			'observability',
			'handled_error',
			'tail',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPreviewWorkerLogsQuery',
				async () =>
					await queryPreviewWorkerLogs({
						env: ctx.env,
						scriptName: args.scriptName,
						windowMinutes: args.windowMinutes,
						limit: args.limit,
						messageContains: args.messageContains,
						level: args.level,
					}),
				{
					resultOf: (result) => (result.ok ? 'success' : 'failure'),
					successReason: (result) =>
						`script=${result.scriptName};ok=${result.ok};configured=${result.configured};returned=${result.totalReturned}`,
				},
			)
		},
	},
)
