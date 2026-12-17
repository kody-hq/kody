import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { parseListingOwnerUsername } from '#universal/community-links.ts'

const maxLeftoverLinesInPrompt = 10

/**
 * One sentence for the install prompts when the fork still names its origin
 * after the fork rewrite. Empty when nothing is left.
 */
function leftoverOriginReferencesSentence(input: {
	targetName: string
	leftoverOriginReferences?: Array<{ file: string; line: number }>
}) {
	const leftovers = input.leftoverOriginReferences ?? []
	if (leftovers.length === 0) return ''
	const listed = leftovers
		.slice(0, maxLeftoverLinesInPrompt)
		.map((leftover) => `${leftover.file}:${leftover.line}`)
		.join(', ')
	const more =
		leftovers.length > maxLeftoverLinesInPrompt
			? ` and ${leftovers.length - maxLeftoverLinesInPrompt} more`
			: ''
	return ` The fork still names the package it was forked from on these lines: ${listed}${more}. Review each one and change it to "${input.targetName}" where it should follow the fork.`
}

export function buildInstallSuccessPrompt(input: {
	targetName: string
	leftoverOriginReferences?: Array<{ file: string; line: number }>
}) {
	return orgScopedAgentPrompt(
		`I just one-click installed the public package "${input.targetName}" into my Kody account. Call packageGet for export and secret metadata (it does not return files). Then open a repo session with repoOpenSession({ target: { kind: "package", kody_id: ${JSON.stringify(input.targetName)} } }) and repoReadFile README.md and AGENTS.md. Walk me through any remaining setup: create required secrets or OAuth connections, approve package secret access if prompted, and run a quick test to confirm it works.${leftoverOriginReferencesSentence(input)}`,
		parseListingOwnerUsername(input.targetName),
	)
}

export function buildInstallAdaptPrompt(input: {
	targetName: string
	sourceId?: string
	leftoverOriginReferences?: Array<{ file: string; line: number }>
}) {
	return orgScopedAgentPrompt(
		`I one-click installed the public package "${input.targetName}" on Kody, but it needs adaptation before it can be published. ${input.sourceId ? `The fork is an inert source in my account (source_id: ${input.sourceId}). ` : ''}Open it with repoOpenSession, do a read-only safety review of all files, fix the failing publish checks (re-implement or remove any cross-scope kody:@ imports), rewrite the README Intent section for my goals, then publish with repoPublishSession.${leftoverOriginReferencesSentence(input)}`,
		parseListingOwnerUsername(input.targetName),
	)
}
