import { orgScopedAgentPrompt } from './org-copy.ts'

/**
 * Clipboard-only handoff for the workspace Apps empty state. Copying this
 * string runs nothing; the person pastes it into their agent.
 */
export function workspaceAppsAgentPrompt(orgSlug: string) {
	const slug = orgSlug.trim().replace(/^@/, '')
	return orgScopedAgentPrompt(
		[
			`Build a hosted app for my Kody workspace @${slug}.`,
			'Open search({ entity: ["guide:package_apps", "guide:package_authoring"] }) first.',
			`Start with a simple dashboard, such as a status board. Set package.json#kody.app so it appears on /@${slug}/-/apps.`,
			'Create or update the package in this workspace, save or publish it, then show me where to open the app. Explain what you will change and get my approval before publishing or deleting anything.',
		].join('\n\n'),
		slug,
	)
}
