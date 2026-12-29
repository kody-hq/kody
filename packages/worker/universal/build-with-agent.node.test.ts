import { expect, test } from 'vitest'
import { businessOnboardingHref } from './business-onboarding.ts'
import { buildWithAgentPrompt } from './build-with-agent.ts'

test('the build prompt links the playbook and keeps the selected sign-in path', () => {
	const normal = buildWithAgentPrompt()
	const business = buildWithAgentPrompt({ business: true })
	const direct = buildWithAgentPrompt({ onboardingPage: false })
	for (const prompt of [normal, business, direct]) {
		expect(prompt).toContain('https://kody.codes/docs/agent-wiki-build.md')
		expect(prompt).not.toContain('\n')
	}
	expect(normal).toContain('https://kody.codes/onboarding')
	expect(business).toContain(`https://kody.codes${businessOnboardingHref}`)
	expect(direct).not.toContain('/onboarding')
	expect(direct).toContain('connecting this agent directly')
})
