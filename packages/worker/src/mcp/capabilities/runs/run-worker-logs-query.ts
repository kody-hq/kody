import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { queryWorkerObservability } from '#mcp/cloudflare/worker-observability.ts'
import { findStartedContextRun } from '#worker/execution-contexts/service.ts'
import {
	hopDiagnosticEventType,
	hopDiagnosticIdSchema,
	hopDiagnosticRunIdSchema,
	publicHopDiagnosticSchema,
	readHopDiagnostics,
	runIdFromHopDiagnosticId,
} from '#worker/execution-contexts/hop-diagnostic.ts'

const inputSchema = z.object({
	run_id: hopDiagnosticRunIdSchema
		.optional()
		.describe(
			'A run you started on an execution context. Required unless hop_id is supplied.',
		),
	hop_id: hopDiagnosticIdSchema
		.optional()
		.describe(
			'A hop correlation ID from this capability or the Kody-ECP-Hop response header.',
		),
})

const outputSchema = z.object({
	status: z.enum(['ok', 'not_found', 'not_configured', 'query_failed']),
	events: z.array(publicHopDiagnosticSchema),
})

export const runWorkerLogsQueryCapability = defineDomainCapability(
	capabilityDomainNames.runs,
	{
		name: 'runWorkerLogsQuery',
		description:
			'Read up to 100 Worker hop diagnostics from the last three hours for an execution-context run you started. Supply run_id, hop_id, or both. Returns fixed HTTP status and lease rejection codes, never raw log text.',
		keywords: [
			'run',
			'worker',
			'logs',
			'execution context',
			'hop',
			'diagnostics',
		],
		readOnly: true,
		idempotent: true,
		orgPermission: 'none',
		contextRuns: 'deny',
		requiresLivePerson: true,
		featureFlag: 'run-worker-logs',
		inputSchema,
		outputSchema,
		async handler(args, ctx): Promise<z.infer<typeof outputSchema>> {
			const request = requireMcpRequest(ctx.callerContext)
			const requesterId = request.actor?.userId
			if (!requesterId)
				throw new McpCallerError('Authenticated org member required.')
			const hopRunId = args.hop_id
				? runIdFromHopDiagnosticId(args.hop_id)
				: null
			const runId = args.run_id ?? hopRunId
			if (!args.run_id && !args.hop_id) {
				throw new McpCallerError('Specify run_id or hop_id.')
			}
			if (!runId || (args.hop_id && hopRunId !== runId)) {
				return { status: 'not_found', events: [] }
			}
			const orgId = request.org.id
			const run = await findStartedContextRun(ctx.env, {
				orgId,
				userId: requesterId,
				runId,
			})
			if (run?.id !== runId) return { status: 'not_found', events: [] }

			const toMs = Date.now()
			const filters = [
				['diagnosticType', hopDiagnosticEventType],
				['diagnosticRunId', runId],
				['diagnosticOrgId', orgId],
				['diagnosticRequesterId', requesterId],
				...(args.hop_id ? ([['hop_id', args.hop_id]] as const) : []),
			] as const
			const result = await queryWorkerObservability({
				env: ctx.env,
				queryId: `run-worker-logs-${crypto.randomUUID()}`,
				fromMs: toMs - 3 * 60 * 60_000,
				toMs,
				limit: 100,
				filters: filters.map(([key, value]) => ({
					key,
					value,
					operation: 'eq',
					type: 'string',
				})),
			}).catch(() => ({ kind: 'transport_failed' }) as const)
			if (result.kind === 'not_configured') {
				return { status: 'not_configured', events: [] }
			}
			if (result.kind !== 'ok') return { status: 'query_failed', events: [] }
			const events = await readHopDiagnostics({
				env: ctx.env,
				owner: { runId, orgId, requesterId },
				hopId: args.hop_id,
				events: result.events.slice(0, 100),
			})
			return { status: 'ok', events }
		},
	},
)
