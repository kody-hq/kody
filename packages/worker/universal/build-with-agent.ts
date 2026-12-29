import { businessOnboardingHref } from './business-onboarding.ts'

/**
 * Public handoff for agents that may not have a Kody connection yet. With
 * `onboardingPage: false` the agent walks the person through connecting
 * from the public connection docs instead of sending them to `/onboarding`.
 */
export function buildWithAgentPrompt(
	options: { business?: boolean; onboardingPage?: boolean } = {},
) {
	const { business = false, onboardingPage = true } = options
	const start = onboardingPage
		? ` If we’re not connected, start at https://kody.codes${business ? businessOnboardingHref : '/onboarding'}`
		: ' If we’re not connected, walk me through connecting this agent directly.'
	return `Help me build one useful thing with Kody using https://kody.codes/docs/agent-wiki-build.md.${start}`
}
