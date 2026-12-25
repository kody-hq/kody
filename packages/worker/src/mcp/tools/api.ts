import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { redactKodyCredentials } from '@kody-internal/shared/api-token-format.ts'
import {
	defaultExecutionResponseLimitBytes,
	formatLimitedExecutionOutput,
	limitExecutionResultValue,
} from '#mcp/executor.ts'
import { resolveMcpOAuthClientKind } from '#mcp/oauth-client-kind.ts'
import {
	cliExecuteGuidanceForMcpClient,
	mcpClientCliSupport,
} from '#universal/prefer-local-cli-execute.ts'
import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import { callerContextFields, logMcpEvent } from '#mcp/observability.ts'
import {
	mcpCallWorkspaceOutput,
	mcpWorkspaceField,
	resolveMcpCallWorkspace,
} from '#mcp/call-workspace.ts'
import { createApiInvocationContext } from '#worker/open-api/context.ts'
import { ApiError, toApiError } from '#worker/open-api/errors.ts'
import type * as OpenApiInvoke from '#worker/open-api/invoke.ts'
import { buildKodyToolIcons } from './tool-icons.ts'
import { finishToolTiming, startToolTiming } from './tool-timing.ts'
import { isolateMemo } from '#worker/isolate-memo.ts'

// The operation catalog builds zod schemas at module scope; load it on the
// first api call instead of during platform startup (see startup-budget.md).
const loadOpenApiInvoke: () => Promise<typeof OpenApiInvoke> = isolateMemo(
	() => import('#worker/open-api/invoke.ts'),
)

const apiToolDescription = [
	'Call one Kody HTTP API operation without a sandbox or execute quota. Catalog: https://api.kody.codes/openapi.json.',
	'',
	'- `operationId`: an ID from the catalog, e.g. `packageList`, `secretSet` or `jobRunNow`. Search detail marks execute-only capabilities such as `webhookSyntheticDispatch`.',
	'- `params`: one flat object with path, query and body fields together.',
	'',
	'Use `execute` instead when you need to compose several calls, transform results, fetch external URLs, or call an execute-only capability.',
].join('\n')

const apiCliBootstrapDescription =
	"On MCP, call `cliCredentialBootstrap` without params. Run its `cli_command` to redeem the one-use `kody_bc_…` (not a `kody_at_…`), then `npx @kodycodes/cli@latest execute --code '…'`. No second OAuth or `tokenCreate`. Humans can run `kody login`, then `kody execute`. Use `tokenCreate` only for CI/headless without MCP; set a lifetime and put the token in `KODY_API_TOKEN`, never chat. If local cannot run, fix the environment or use Open API / MCP `api`. See https://kody.codes/docs/local-execute and https://kody.codes/docs/open-api."

const apiToolAnnotations = {
	readOnlyHint: false,
	destructiveHint: true,
	idempotentHint: false,
	openWorldHint: true,
} satisfies ToolAnnotations

/**
 * Advertised MCP output schema for the api tool's `structuredContent`
 * envelope. Single source of truth for tools/list JSON Schema and
 * {@link ApiToolStructuredContent} — keep every emitted top-level key here.
 */
export const apiToolOutputSchema = {
	org: mcpWorkspaceField,
	operationId: z.string().describe('The operation that ran.'),
	result: z
		.unknown()
		.optional()
		.describe('Operation result (JSON) when the call succeeded.'),
	error: z
		.object({
			code: z.string(),
			message: z.string(),
			details: z.unknown().optional(),
		})
		.optional()
		.describe('Error envelope when the call failed (isError is set).'),
	truncated: z
		.boolean()
		.optional()
		.describe('True when the result was truncated to fit the response limit.'),
	note: z.string().optional().describe('Explains a truncated result.'),
}

/** Register the MCP `api` tool for signed-in callers. */
export async function registerApiTool(agent: McpRegistrationAgent) {
	const env = agent.getEnv()
	const caller = agent.getCallerContext()
	const kind = await resolveMcpOAuthClientKind(env, caller.oauthClientId)
	const icons = buildKodyToolIcons(caller.baseUrl)
	agent.server.registerTool(
		'api',
		{
			title: 'Kody API',
			description:
				mcpClientCliSupport(kind) === 'web-only'
					? apiToolDescription
					: `${apiToolDescription}\n\n${cliExecuteGuidanceForMcpClient(kind)}\n${apiCliBootstrapDescription}`,
			inputSchema: {
				org: mcpWorkspaceField,
				operationId: z
					.string()
					.min(1)
					.describe(
						'Operation id: a Kody capability name or a token operation such as tokenCreate.',
					),
				params: z
					.record(z.string(), z.unknown())
					.optional()
					.describe('Operation input as one flat JSON object.'),
			},
			outputSchema: apiToolOutputSchema,
			annotations: apiToolAnnotations,
			...(icons ? { icons } : {}),
		},
		async ({
			operationId,
			params,
			org,
		}: {
			operationId: string
			params?: Record<string, unknown>
			org?: string
		}) => {
			const timingStart = startToolTiming()
			const callerContext = agent.getCallerContext()
			const fields = callerContextFields(callerContext)
			const logFields = {
				category: 'mcp' as const,
				tool: 'api' as const,
				toolName: 'api',
				capabilityName: operationId,
				baseUrl: fields.baseUrl,
				hasUser: fields.hasUser,
				...(fields.userId ? { userId: fields.userId } : {}),
				...(operationId === 'cliCredentialBootstrap' && {
					context: { mcpClientKind: kind ?? 'unknown', lane: agent.lane },
				}),
			}
			try {
				const user = callerContext.user
				if (!user) {
					throw new ApiError({
						status: 401,
						code: 'unauthorized',
						message: 'The api tool requires a signed-in Kody user.',
					})
				}
				const { invokeApiOperation, isAccountLevelMcpOperation } =
					await loadOpenApiInvoke()
				const accountLevel =
					callerContext.orgRouting &&
					(await isAccountLevelMcpOperation(operationId))
				const scoped = await resolveMcpCallWorkspace(
					env,
					callerContext,
					org,
					!accountLevel,
				)
				const result = await invokeApiOperation({
					operationId,
					params: params ?? {},
					ctx: createApiInvocationContext({
						env,
						callerContext: { ...scoped, user },
						principal: { kind: 'mcp' },
						...(agent.waitUntil
							? { waitUntil: agent.waitUntil.bind(agent) }
							: {}),
					}),
				})
				const limited = limitExecutionResultValue(
					result ?? null,
					defaultExecutionResponseLimitBytes,
				)
				logMcpEvent({
					...logFields,
					outcome: 'success',
					durationMs: finishToolTiming(timingStart).durationMs,
				})
				return {
					content: [
						{
							type: 'text' as const,
							text: formatLimitedExecutionOutput(limited),
						},
					],
					structuredContent: {
						operationId,
						...mcpCallWorkspaceOutput(scoped),
						result: limited.value,
						...(limited.truncated
							? { truncated: true, note: limited.note }
							: {}),
					},
				}
			} catch (error) {
				const apiError = toApiError(error, { operation: 'mcp_api' })
				logMcpEvent({
					...logFields,
					outcome: 'failure',
					durationMs: finishToolTiming(timingStart).durationMs,
					failurePhase: 'handler',
					errorName: apiError.code,
					errorMessage: redactKodyCredentials(apiError.message),
					callerError: apiError.status < 500,
					cause: error,
				})
				return apiToolErrorResponse(operationId, apiError)
			}
		},
	)
}

function apiToolErrorResponse(
	operationId: string,
	apiError: ReturnType<typeof toApiError>,
) {
	const body = apiError.toBody()
	return {
		isError: true,
		content: [
			{
				type: 'text' as const,
				text: `Error (${body.error.code}): ${body.error.message}${
					body.error.details === undefined
						? ''
						: `\n\n${JSON.stringify(body.error.details, null, 2)}`
				}`,
			},
		],
		structuredContent: { operationId, error: body.error },
	}
}
