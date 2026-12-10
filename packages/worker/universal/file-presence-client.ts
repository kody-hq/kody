import { z } from 'zod'
import type { IconName } from './icon-names.ts'
import { classifyMcpClientName } from './connected-mcp-agents.ts'
import type { McpClientKind } from './onboarding-mcp-clients.ts'

type PresenceMark = { icon: IconName; label: string }

const filePresenceMarks = {
	'grok-bot': { icon: 'agent-grok-bot', label: 'Grok Bot (agent)' },
	grok: { icon: 'agent-grok', label: 'Grok (agent)' },
	claude: { icon: 'agent-claude', label: 'Claude (agent)' },
	cursor: { icon: 'agent-cursor', label: 'Cursor (agent)' },
	devin: { icon: 'agent-devin', label: 'Devin (agent)' },
	chatgpt: { icon: 'agent-chatgpt', label: 'ChatGPT (agent)' },
	'kody-cli': { icon: 'terminal', label: 'Kody CLI' },
} as const satisfies Record<string, PresenceMark>

export type FilePresenceClient = keyof typeof filePresenceMarks

export const filePresenceClientSchema = z.enum(
	Object.keys(filePresenceMarks) as Array<FilePresenceClient>,
)

const filePresenceMcpClients: Partial<
	Record<McpClientKind, FilePresenceClient>
> = {
	'grok-bot': 'grok-bot',
	'grok-cli': 'grok',
	grok: 'grok',
	'claude-code': 'claude',
	'claude-desktop': 'claude',
	cursor: 'cursor',
	'cursor-cloud': 'cursor',
	'cursor-local': 'cursor',
	devin: 'devin',
	chatgpt: 'chatgpt',
}

export function filePresenceClientForMcpKind(kind: McpClientKind | null) {
	return kind ? filePresenceMcpClients[kind] : undefined
}

export function filePresenceClientForMcpName(name: string | null | undefined) {
	return filePresenceClientForMcpKind(classifyMcpClientName(name ?? null).kind)
}

export function isFilePresenceClient(
	value: unknown,
): value is FilePresenceClient {
	return filePresenceClientSchema.safeParse(value).success
}

export function filePresenceMark(clientKind: unknown): PresenceMark {
	return isFilePresenceClient(clientKind)
		? filePresenceMarks[clientKind]
		: { icon: 'robot', label: 'Unknown agent' }
}
