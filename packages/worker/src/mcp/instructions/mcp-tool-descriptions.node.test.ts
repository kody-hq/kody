import { expect, test } from 'vitest'
import {
	describeExecuteTool,
	executeToolDescription,
} from '#mcp/instructions/execute-tool-description.ts'
import { mcpServerInstructionsClientHeadLimitChars } from '#mcp/mcp-user-server-instruction-limits.ts'
import { searchTool } from '#mcp/tools/search-tool-definition.ts'

test('search and execute tool descriptions fit a 2048-character client cut', () => {
	expect(searchTool.description.length).toBeLessThan(
		mcpServerInstructionsClientHeadLimitChars,
	)
	expect(executeToolDescription.length).toBeLessThan(
		mcpServerInstructionsClientHeadLimitChars,
	)
})

test('execute describes local execution only where applicable', () => {
	expect(describeExecuteTool('grok-bot')).toContain('which kody')
	expect(describeExecuteTool('chatgpt')).not.toMatch(
		/shell|cliCredentialBootstrap/,
	)
	expect(describeExecuteTool(null)).toContain('If you can run shell commands')
})
