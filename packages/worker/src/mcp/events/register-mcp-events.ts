import {
	ProtocolError,
	type McpServer,
	type ServerCapabilities,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import {
	mcpCallWorkspaceOutput,
	mcpWorkspaceField,
	resolveMcpCallWorkspace,
} from '#mcp/call-workspace.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { mcpEventsExtensionFlagKey } from '#universal/feature-flags/registry.ts'
import { resolveCallerFeatureFlagEvaluations } from '#mcp/capabilities/access-control.ts'
import { recordMcpEventsClientsFlagExposure } from '#worker/feature-flags/mcp-events-clients-exposure.ts'
import {
	mcpEventsListMethod,
	mcpEventsSubscribeMethod,
	mcpEventsUnsubscribeMethod,
} from './constants.ts'
import { listMcpEventSources, mcpEventInputSchema } from './list-events.ts'
import {
	mcpEventsSubscribeParamsSchema,
	mcpEventsSubscribeResultSchema,
	subscribeMcpEvent,
	type McpEventsPrincipal,
} from './subscribe.ts'
import {
	mcpEventsUnsubscribeParamsSchema,
	mcpEventsUnsubscribeResultSchema,
	unsubscribeMcpEvent,
} from './unsubscribe.ts'

const mcpEventsListParamsSchema = z
	.looseObject({
		cursor: z.string().nullable().optional(),
		org: mcpWorkspaceField,
	})
	.optional()

const mcpEventsListResultSchema = z.object({
	events: z.array(
		z.object({
			name: z.string(),
			description: z.string(),
			delivery: z.array(z.literal('webhook')),
			inputSchema: z.record(z.string(), z.unknown()),
			payloadSchema: z.record(z.string(), z.unknown()),
		}),
	),
})

/**
 * Progressive enhancement on the stateless lane, following the OpenAI MCP
 * Events profile: the server advertises `events` and clients declare
 * nothing. Kody advertises `events` and serves
 * `events/list|subscribe|unsubscribe` only when the caller is an OAuth
 * principal and the `mcp-events-extension` flag is on for the user.
 * Otherwise nothing is registered and the methods answer MethodNotFound.
 * See ADR 0087.
 *
 * SDK workaround: `ServerCapabilitiesSchema` has no `events` key, so the
 * typed capability object cannot name it; the SDK spreads capabilities into
 * the `server/discover` result at runtime, so the cast is load-bearing only
 * for types. Custom methods use the 3-arg `setRequestHandler` form.
 */
export async function registerMcpEvents(input: {
	server: McpServer
	env: Env
	callerContext: McpCallerContext
	oauthClientId: string | null
	oauthGrantId: string | null
	parsedBody: unknown
}): Promise<boolean> {
	if (
		!input.callerContext.user?.userId ||
		!input.oauthClientId ||
		!input.oauthGrantId
	)
		return false
	const { parsedBody } = input
	let callerContext = input.callerContext
	if (
		isRecord(parsedBody) &&
		(parsedBody['method'] === mcpEventsListMethod ||
			parsedBody['method'] === mcpEventsSubscribeMethod ||
			parsedBody['method'] === mcpEventsUnsubscribeMethod)
	) {
		const params = parsedBody['params']
		const org = mcpWorkspaceField.safeParse(
			isRecord(params) ? params['org'] : undefined,
		)
		if (org.success) {
			try {
				callerContext = await resolveMcpCallWorkspace(
					input.env,
					callerContext,
					org.data,
				)
			} catch (error) {
				if (!(error instanceof ApiError)) throw error
				throw new ProtocolError(-32602, error.message, error.toBody().error)
			}
		}
	}
	// Dedicated exposure site: do not use resolveCallerFeatureFlags (evaluation
	// chokepoint) so execute and other non-events clients stay out of cohorts.
	// Clients no longer declare events support, so the exposure is written
	// when the client calls an `events/*` method, not on every request.
	const evaluations = await resolveCallerFeatureFlagEvaluations(
		input.env,
		callerContext,
	)
	const evaluation = evaluations?.[mcpEventsExtensionFlagKey]
	if (!evaluation?.enabled) return false
	const stableUserId = input.callerContext.user.userId
	let exposure: Promise<void> | null = null
	const recordExposure = async () => {
		exposure ??= recordMcpEventsClientsFlagExposure({
			env: input.env,
			stableUserId,
			evaluation,
		})
		await exposure
	}

	const principal: McpEventsPrincipal = {
		env: input.env,
		callerContext,
		oauthClientId: input.oauthClientId,
		oauthGrantId: input.oauthGrantId,
	}
	const eventsCapability: Record<string, unknown> = { events: {} }
	input.server.server.registerCapabilities(
		eventsCapability as ServerCapabilities,
	)
	input.server.server.setRequestHandler(
		mcpEventsListMethod,
		{ params: mcpEventsListParamsSchema, result: mcpEventsListResultSchema },
		async () => {
			await recordExposure()
			const sources = await listMcpEventSources({
				env: input.env,
				callerContext,
			})
			return {
				events: [...sources.values()].map(({ definition }) => ({
					...definition,
					inputSchema: { ...mcpEventInputSchema },
				})),
			}
		},
	)
	input.server.server.setRequestHandler(
		mcpEventsSubscribeMethod,
		{
			params: mcpEventsSubscribeParamsSchema.extend({ org: mcpWorkspaceField }),
			result: mcpEventsSubscribeResultSchema.extend({ org: mcpWorkspaceField }),
		},
		async (params) => {
			await recordExposure()
			try {
				const result = await subscribeMcpEvent(principal, params)
				return { ...result, ...mcpCallWorkspaceOutput(callerContext) }
			} catch (error) {
				if (!(error instanceof ApiError)) throw error
				throw new ProtocolError(-32602, error.message, error.toBody().error)
			}
		},
	)
	input.server.server.setRequestHandler(
		mcpEventsUnsubscribeMethod,
		{
			params: mcpEventsUnsubscribeParamsSchema.extend({
				org: mcpWorkspaceField,
			}),
			result: mcpEventsUnsubscribeResultSchema,
		},
		async (params) => {
			await recordExposure()
			try {
				return await unsubscribeMcpEvent(principal, params)
			} catch (error) {
				if (!(error instanceof ApiError)) throw error
				throw new ProtocolError(-32602, error.message, error.toBody().error)
			}
		},
	)
	return true
}
