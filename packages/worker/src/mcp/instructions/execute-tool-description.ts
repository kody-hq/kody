import type { McpClientKind } from '#universal/onboarding-mcp-clients.ts'
import { cliExecuteGuidanceForMcpClient } from '#universal/prefer-local-cli-execute.ts'

export function describeExecuteTool(kind?: McpClientKind | null) {
	return `${cliExecuteGuidanceForMcpClient(kind)}

Run one ephemeral ESM module with the caller's credentials. Calls can send, publish, delete, write, or spend money. Start with the snippet from search detail; reuse package exports, project large results, and pass named \`credentials\` if needed. Secret hosts may require approval.

Keep \`code\` and its import graph stable for the UTC day to reuse the isolate; vary \`params\`. If the result is \`inProgress\`, poll \`runGet\`. Retry only with the returned \`idempotencyKey\` to avoid duplicating side effects. See https://kody.codes/docs/search-and-execute for run locations and result details.

import { kody } from 'kody:runtime'
export default async function main(params) {
  return await kody.capability_id(params)
}`
}

export const executeToolDescription = describeExecuteTool()
