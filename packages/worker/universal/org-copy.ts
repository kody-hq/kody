import { normalizeOrgSlug } from './org-binding/url.ts'
import { isOrganizationSlug } from './org-pages.ts'

function copyOrgSlug(value: string | null | undefined) {
	const slug = normalizeOrgSlug(value ?? '').replace(/^@/, '')
	return isOrganizationSlug(slug) ? slug : null
}

export function orgScopedMcpUrl(
	value: string,
	orgSlug: string | null | undefined,
) {
	const slug = copyOrgSlug(orgSlug)
	if (!value || !slug) return value
	const url = new URL(value)
	url.searchParams.set('org', slug)
	return url.href
}

export function orgScopedKodyCommand(
	command: string,
	orgSlug: string | null | undefined,
) {
	const slug = copyOrgSlug(orgSlug)
	return slug ? `${command} --org ${slug}` : command
}

export function orgScopedAgentPrompt(
	prompt: string,
	orgSlug: string | null | undefined,
) {
	const slug = copyOrgSlug(orgSlug)
	if (!slug) return prompt
	return [
		`Do this in the Kody org @${slug}.`,
		`For Kody MCP, use a connection configured with \`?org=${slug}\` on its MCP URL. For the Kody CLI, pass \`--org ${slug}\` to org-scoped commands.`,
		prompt,
	].join('\n\n')
}
