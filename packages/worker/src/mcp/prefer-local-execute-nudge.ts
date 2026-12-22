import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { utcDayKey } from '@kody-internal/shared/date-keys.ts'
import {
	mcpClientCliSupport,
	preferLocalExecuteNudgeWarning,
} from '#universal/prefer-local-cli-execute.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { logMcpEvent } from './observability.ts'
import { resolveMcpOAuthClientKind } from './oauth-client-kind.ts'
import type { McpRegistrationAgent } from './mcp-registration-agent.ts'

export async function claimPreferLocalExecuteNudge(input: {
	env: Env
	callerContext: McpCallerContext
	conversationId: string
	callerSuppliedConversationId: boolean
	lane: NonNullable<McpRegistrationAgent['lane']>
	durationMs: number
}): Promise<string | null> {
	const userId = input.callerContext.user?.userId
	const conversationId = input.conversationId.trim()
	if (!userId || !conversationId) return null
	const kind = await resolveMcpOAuthClientKind(
		input.env,
		input.callerContext.oauthClientId,
	)
	if (mcpClientCliSupport(kind) !== 'coding') return null
	try {
		const claim = await input.env.APP_DB.prepare(
			`INSERT INTO mcp_cli_execute_nudge_claims
			   (person_id, conversation_id, no_conversation_day)
			 VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
		)
			.bind(
				userId,
				conversationId,
				input.callerSuppliedConversationId ? null : utcDayKey(),
			)
			.run()
		if (claim.meta.changes !== 1) return null
	} catch (error) {
		reportHandledError('mcp-cli-execute-nudge-claim', error)
		return null
	}
	logMcpEvent({
		category: 'mcp',
		tool: 'execute',
		toolName: 'execute',
		message: 'cli-execute-nudge-delivered',
		outcome: 'success',
		durationMs: input.durationMs,
		baseUrl: input.callerContext.baseUrl,
		hasUser: true,
		userId,
		conversationId,
		context: { mcpClientKind: kind, lane: input.lane },
	})
	return preferLocalExecuteNudgeWarning
}
