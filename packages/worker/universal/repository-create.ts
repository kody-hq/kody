import {
	kodyInstanceNamePattern,
	normalizeKodyInstanceName,
} from '@kody-internal/shared/stable-name.ts'
import { orgScopedAgentPrompt, orgScopedMcpUrl } from './org-copy.ts'

/** Repo name rules shared with `repoCreate` (`assertValidUserRepoName`). */
export const repositoryNameHint =
	'Use lowercase letters, numbers, and dashes. Start and end with a letter or number. Up to 64 characters.'

export const repositoryNameMaxLength = 64

/** The same check `repoCreate` runs, for live feedback before submit. */
export function repositoryNameError(name: string): string | null {
	const normalized = normalizeKodyInstanceName(name)
	if (!normalized) return 'Enter a repository name.'
	if (normalized.length > repositoryNameMaxLength)
		return `Repository names can be up to ${repositoryNameMaxLength} characters.`
	if (/[^a-z0-9-]/.test(normalized))
		return 'Repository names can only use lowercase letters, numbers, and dashes.'
	if (!kodyInstanceNamePattern.test(normalized))
		return 'Repository names must start and end with a letter or number.'
	return null
}

export type RepositoryOwnerOption = {
	slug: string
	displayName: string | null
	personal: boolean
}

export type RepositoryCreateOptions = {
	ok: true
	owners: Array<RepositoryOwnerOption>
}

export type RepositoryCreated = {
	ok: true
	owner: string
	name: string
	personal: boolean
	repositoryHref: string
	cloneUrl: string
	prompt: string
}

type RepositoryCreateRefused = {
	ok: false
	error: string
	field: 'name' | 'owner' | null
}

export type RepositoryCreateResult = RepositoryCreated | RepositoryCreateRefused

export function buildRepositoryStartPrompt(input: {
	origin: string
	owner: string
	name: string
	/** The repository page cannot tell whether anything was pushed yet. */
	existing?: boolean
}): string {
	const ref = `@${input.owner}/${input.name}`
	const cloneUrl = repositoryCloneUrl(input)
	const mcpUrl = orgScopedMcpUrl(
		new URL('/mcp', input.origin).href,
		input.owner,
	)
	const state = input.existing ? '' : ' It’s new, empty, and private.'
	return orgScopedAgentPrompt(
		`Help me start work in my Kody repository ${ref} using https://kody.codes/docs/agent-wiki-repository.md.${state} Clone URL: ${cloneUrl} (MCP: ${mcpUrl}).`,
		input.owner,
	)
}

export function repositoryCloneUrl(input: {
	origin: string
	owner: string
	name: string
}) {
	return `${new URL(input.origin).origin}/@${input.owner}/${input.name}.git`
}
