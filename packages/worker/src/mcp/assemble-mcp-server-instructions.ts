/**
 * Assemble MCP server instructions for a caller: neutral stub + optional
 * user overlay. Both `/mcp` lanes call this helper.
 */

import * as Effect from 'effect/Effect'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { buildMcpServerInstructions } from '#mcp/server-instructions.ts'
import { getMcpUserServerInstructions } from '#mcp/user-server-instructions-repo.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { workspaceScopeAgentNote } from '#universal/workspace-scope.ts'

export const assembleMcpServerInstructionsForCaller = Effect.fn(
	'mcp.assembleMcpServerInstructionsForCaller',
)(function* (input: { env: Env; callerContext: McpCallerContext }) {
	const userId = input.callerContext.user?.userId ?? null
	const overlay =
		userId !== null
			? yield* getMcpUserServerInstructions(input.env.APP_DB, userId)
			: null
	const base = buildMcpServerInstructions(overlay)
	const request = input.callerContext.request
	const slug = request?.org.slug?.trim()
	if (!slug || !request) return base
	const personal = yield* legacy('isPersonalOrg', () =>
		isPersonalOrg(input.env.APP_DB, request.org.id),
	).pipe(Effect.catch(() => Effect.succeed(null)))
	// Kind unknown: omit the note rather than guessing team.
	if (personal === null) return base
	return `${base}

${workspaceScopeAgentNote({
	slug,
	kind: personal ? 'personal' : 'team',
})}`
})
