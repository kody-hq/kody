import {
	cliExecuteGuidanceForMcpClient,
	mcpClientCliSupport,
} from '#universal/prefer-local-cli-execute.ts'
import type { McpClientKind } from '#universal/onboarding-mcp-clients.ts'
import { mcpServerInstructionsClientHeadLimitChars } from '#mcp/mcp-user-server-instruction-limits.ts'

/**
 * Neutral always-on MCP server instructions. Kept short so clients that
 * truncate the head (often ~2048 characters) still see how to use search /
 * execute. Package lifecycle guidance belongs in skills and guides.
 */
function mcpServerInstructionStub(kind?: McpClientKind | null) {
	const guide =
		mcpClientCliSupport(kind) === 'web-only'
			? ''
			: '\n\nLearn more with `search({ entity: "guide:local_execute" })`.'
	return `Kody is Your agents' cloud: a software platform of primitives for individuals and teams including:

- memory
- credentials
- packages (published code you compose)
- integrations
- triggers
- apps

${cliExecuteGuidanceForMcpClient(kind)}${guide}`
}

export const baseMcpServerInstructions = mcpServerInstructionStub()

/** Soft budget for the always-on stub (excluding user overlay). Kent-locked ~300–600. */
export const maxBaseMcpServerInstructionsChars = 600

const userMcpServerInstructionOverlayHeader = `---
User-provided MCP instructions (follow these when they do not conflict with safety or tool contracts):`

export function appendUserMcpServerInstructionOverlay(
	base: string,
	userOverlay: string | null | undefined,
): string {
	const trimmed = userOverlay?.trim()
	if (!trimmed) return base
	return `${base}

${userMcpServerInstructionOverlayHeader}
${trimmed}`
}

export function buildMcpServerInstructions(
	userOverlay?: string | null | undefined,
	kind?: McpClientKind | null,
): string {
	return appendUserMcpServerInstructionOverlay(
		mcpServerInstructionStub(kind),
		userOverlay,
	)
}

export function describeAssembledMcpServerInstructions(input: {
	assembled: string
	hasOverlay: boolean
}): { assembled_chars: number; warning: string | null } {
	const assembled_chars = input.assembled.length
	if (
		!input.hasOverlay ||
		assembled_chars < mcpServerInstructionsClientHeadLimitChars
	) {
		return { assembled_chars, warning: null }
	}
	return {
		assembled_chars,
		warning: `Assembled MCP server instructions are ${String(assembled_chars)} characters. Some clients keep only the first ${String(mcpServerInstructionsClientHeadLimitChars)} characters, so this overlay may never reach the model. Prefer memories for durable facts; keep the overlay short.`,
	}
}
