import { expect, test } from 'vitest'
import {
	chatGptDesktopMcpSteps,
	chatGptWebMcpAvailabilityNote,
	chatGptWebMcpSteps,
	defaultKodyMcpUrl,
} from './onboarding-mcp-clients.ts'
import { findWithAgent } from './with-agents.ts'

test('ChatGPT has separate desktop and web connection paths from onboarding', () => {
	const agent = findWithAgent('chatgpt')
	expect(agent?.setupTitle).toBe('ChatGPT desktop app')
	expect(agent?.steps.map((step) => step.text)).toEqual(chatGptDesktopMcpSteps)
	expect(agent?.steps[1]?.code).toBe(defaultKodyMcpUrl)
	expect(agent?.alternateSetup?.title).toBe('ChatGPT.com')
	expect(agent?.alternateSetup?.note).toBe(chatGptWebMcpAvailabilityNote)
	expect(agent?.alternateSetup?.note).toMatch(
		/Business, only admins and owners .* Enterprise and Edu, admins can grant selected members permission/,
	)
	expect(
		agent?.alternateSetup?.steps
			.slice(0, chatGptWebMcpSteps.length)
			.map((step) => step.text),
	).toEqual(chatGptWebMcpSteps)
	expect(agent?.alternateSetup?.steps[1]?.code).toBe(defaultKodyMcpUrl)
})

test.each([
	['chatgpt', 'codex'],
	['claude', 'claude-code'],
])('%s sends local work to %s with its own connection', (chat, codingAgent) => {
	const handoff = findWithAgent(chat)?.codingHandoff
	expect(handoff?.text).toMatch(
		/website.*local files.*Git repo.*terminal commands/,
	)
	expect(handoff?.text).toMatch(
		/does not carry over.*connect and authorize Kody/,
	)
	expect(handoff?.link.href).toBe(`/with/${codingAgent}`)
})
