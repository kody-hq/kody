/**
 * Assemble MCP server instructions for a caller: neutral stub + optional
 * user overlay. Both `/mcp` lanes call this helper.
 */

import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { buildMcpServerInstructions } from '#mcp/server-instructions.ts'
import { getMcpUserServerInstructions } from '#mcp/user-server-instructions-repo.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { workspaceScopeAgentNote } from '#universal/workspace-scope.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export async function assembleMcpServerInstructionsForCaller(input: {
	env: Env
	callerContext: McpCallerContext
}): Promise<string> {
	const userId = input.callerContext.user?.userId ?? null
	const org = input.callerContext.request?.org
	const slug = org?.slug?.trim()
	const [overlay, kind] = await Promise.all([
		userId !== null
			? getMcpUserServerInstructions(input.env.APP_DB, userId)
			: null,
		org && slug ? readOrgKind(input.env.APP_DB, org.id) : null,
	])
	const base = buildMcpServerInstructions(overlay)
	if (!slug || !kind) return base
	return `${base}

${workspaceScopeAgentNote({ slug, kind })}`
}

async function readOrgKind(db: D1Database, orgId: string) {
	try {
		return (await isPersonalOrg(db, orgId)) ? 'personal' : 'team'
	} catch (error) {
		reportHandledError('assemble-mcp-server-instructions-org-kind-read', error)
		// Kind unknown: omit the note rather than guessing team.
		return null
	}
}
