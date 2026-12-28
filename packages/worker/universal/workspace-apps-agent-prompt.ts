import { orgScopedAgentPrompt } from './org-copy.ts'

/**
 * Clipboard-only handoff for the workspace Apps empty state. Copying this
 * string runs nothing; the person pastes it into their agent.
 */
export function workspaceAppsAgentPrompt(orgSlug: string) {
	const slug = orgSlug.trim().replace(/^@/, '')
	return orgScopedAgentPrompt(
		`Build a simple dashboard for my Kody workspace @${slug} using https://kody.codes/docs/package-apps.md. Show me how to open it from /@${slug}/-/apps, and ask before publishing or deleting anything.`,
		slug,
	)
}
