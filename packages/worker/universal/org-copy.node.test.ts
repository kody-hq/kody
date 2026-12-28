import { expect, test } from 'vitest'
import {
	orgScopedAgentPrompt,
	orgScopedKodyCommand,
	orgScopedMcpUrl,
} from './org-copy.ts'

test('copyable instructions address the org and use the actual MCP and CLI selectors', () => {
	const prompt = orgScopedAgentPrompt(
		'Review the recent runs.',
		'@Example-Team',
	)
	expect(prompt).toContain('Do this in the Kody org @example-team.')
	expect(prompt).toContain('`?org=example-team`')
	expect(prompt).toContain('`--org example-team`')
	expect(prompt).toContain('Review the recent runs.')
	expect(prompt).not.toContain('\n')
	expect(orgScopedKodyCommand('kody login', 'example-team')).toBe(
		'kody login --org example-team',
	)
	expect(orgScopedMcpUrl('https://kody.example/mcp', '@Example-Team')).toBe(
		'https://kody.example/mcp?org=example-team',
	)
})

test('copyable instructions do not invent an org', () => {
	expect(orgScopedAgentPrompt('Connect Kody.', null)).toBe('Connect Kody.')
	expect(orgScopedKodyCommand('kody login', null)).toBe('kody login')
	expect(orgScopedMcpUrl('', 'example-team')).toBe('')
	expect(orgScopedKodyCommand('kody login', 'team; printf invalid')).toBe(
		'kody login',
	)
})
