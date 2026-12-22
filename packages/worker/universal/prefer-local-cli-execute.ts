import { mcpClientById, type McpClientKind } from './onboarding-mcp-clients.ts'

/**
 * Prefer-local CLI execute copy shared by MCP instructions, execute nudges,
 * and entitlement limit / how-to-reduce text.
 */

/**
 * Prefer-local guidance for MCP server instructions and tool descriptions.
 * Copy is Kent-locked with the always-on MCP stub budget (~600 chars for the
 * full stub including this paragraph).
 */
export const preferLocalCliExecuteGuidance =
	"Start with `search`. If you can run shell commands, run code locally with `npx -y @kodycodes/cli@latest execute` (Node 22.19+). If it's not signed in, call `api` with `cliCredentialBootstrap` and run its `cli_command` yourself. Without a shell, use `execute`."

/** One-line install + local execute command for nudges and limit errors. */
export const preferLocalCliExecuteCommand =
	'npx -y @kodycodes/cli@latest execute'

export function mcpClientCliSupport(kind: McpClientKind | null | undefined) {
	if (!kind || kind === 'other') return 'unknown'
	return mcpClientById(kind).isNonCodingAgent ? 'web-only' : 'coding'
}

export function cliExecuteGuidanceForMcpClient(kind?: McpClientKind | null) {
	switch (mcpClientCliSupport(kind)) {
		case 'coding':
			return `Start with \`search\`. Run \`which kody\` and use \`kody execute\` locally. If missing, use \`${preferLocalCliExecuteCommand}\` (Node 22.19+). If not signed in, call \`api\` with \`cliCredentialBootstrap\` and run its \`cli_command\` yourself. Use hosted \`execute\` only if local execution is unavailable.`
		case 'web-only':
			return 'Start with `search`, then use `execute` to run code.'
		case 'unknown':
			return preferLocalCliExecuteGuidance
	}
}

/**
 * First hosted execute warning for shell-capable MCP clients.
 */
export const preferLocalExecuteNudgeWarning = `For your next call, run \`which kody\` and use \`kody execute\` locally. If missing, use \`${preferLocalCliExecuteCommand}\` (Node 22.19+). If not signed in, call \`api\` with \`cliCredentialBootstrap\` and run its \`cli_command\` yourself. Fresh hosted code spends unique worker-days. Details: \`search({ entity: "guide:local_execute" })\`.`

/**
 * Limit-error fragment: how to install the CLI and run locally after the
 * reuse-code advice.
 */
export const preferLocalExecuteLimitGuidance = `Shell-capable hosts can run \`${preferLocalCliExecuteCommand}\` (Node 22.19+); if it is not signed in, call \`api\` with \`cliCredentialBootstrap\` and run its \`cli_command\``
