import { expect, test } from 'vitest'
import { labelInboundMcpClient } from './connected-mcp-agents.ts'
import {
	filePresenceClientForMcpKind,
	filePresenceClientForMcpName,
	filePresenceMark,
	isFilePresenceClient,
} from './file-presence-client.ts'

test.each([
	['grokbot', 'agent-grok-bot', 'Grok Bot (agent)'],
	['Claude Code', 'agent-claude', 'Claude (agent)'],
	['Cursor Cloud', 'agent-cursor', 'Cursor (agent)'],
	['Devin', 'agent-devin', 'Devin (agent)'],
	['ChatGPT', 'agent-chatgpt', 'ChatGPT (agent)'],
])('brands the recognized MCP client %s', (name, icon, label) => {
	expect(filePresenceMark(filePresenceClientForMcpName(name))).toEqual({
		icon,
		label,
	})
})

test('recognizes a registered MCP OAuth client independently of MCP clientInfo', () => {
	const oauth = labelInboundMcpClient({
		clientId: 'opaque-client-id',
		clientName: 'Grok Bot',
	})
	expect(filePresenceClientForMcpKind(oauth.kind)).toBe('grok-bot')
})

test('never exposes unrecognized client metadata and falls back to the robot', () => {
	expect(
		filePresenceMark(filePresenceClientForMcpName('custom-client')),
	).toEqual({
		icon: 'robot',
		label: 'Unknown agent',
	})
	expect(isFilePresenceClient('custom-client')).toBe(false)
	expect(isFilePresenceClient('constructor')).toBe(false)
})

test('uses a terminal for the plain Kody CLI, not the agent fallback', () => {
	expect(filePresenceMark('kody-cli')).toEqual({
		icon: 'terminal',
		label: 'Kody CLI',
	})
})
