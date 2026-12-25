import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'

/** Optional setup guides. The live catalog is the authority for built-in sign-in. */
export type IntegrationProviderSuggestion = {
	id: string
	name: string
	tagline: string
	/** Web slug for the bundled provider setup doc at `/docs/:slug`. */
	guideSlug?: string
}

export const integrationProviderSuggestions: ReadonlyArray<IntegrationProviderSuggestion> =
	[
		{
			id: 'github',
			name: 'GitHub',
			tagline: 'Repos, issues, pull requests, notifications.',
			guideSlug: 'github',
		},
		{
			id: 'google',
			name: 'Google',
			tagline: 'Gmail, Calendar, Drive.',
			guideSlug: 'google',
		},
		{
			id: 'notion',
			name: 'Notion',
			tagline: 'Pages, databases, notes.',
			guideSlug: 'notion',
		},
		{
			id: 'slack',
			name: 'Slack',
			tagline: 'Messages, channels, reminders.',
		},
		{
			id: 'spotify',
			name: 'Spotify',
			tagline: 'Playlists, playback, listening history.',
			guideSlug: 'spotify',
		},
		{
			id: 'x',
			name: 'X (Twitter)',
			tagline: 'Posts, bookmarks, timelines.',
		},
		{
			id: 'discord',
			name: 'Discord',
			tagline: 'Servers, channels, messages.',
			guideSlug: 'discord',
		},
	]

export function buildIntegrationSetupPrompt(
	provider: IntegrationProviderSuggestion,
) {
	return [
		`Help me connect ${provider.name} to my Kody account. Ask what I want to do.`,
		provider.guideSlug
			? `Consult the Kody setup guide with search({ entity: "guide:provider_${provider.guideSlug}" }).`
			: '',
		setupInstructions,
	]
		.filter(Boolean)
		.join(' ')
}

export function buildCustomIntegrationSetupPrompt() {
	return [
		'Help me connect a service to my Kody account. Ask which service and what I want to do.',
		setupInstructions,
	].join(' ')
}

const setupInstructions = [
	'Check the provider’s rules and my saved connections first.',
	'If needed, use integrationPlatformAppList to find a built-in sign-in link or check whether provider-hosted tools support the task.',
	'Only suggest custom setup if those options don’t fit.',
	'Explain the steps, request only the permissions needed and let me approve access on the provider’s site.',
	'Never ask me to share secrets in chat. Verify the connection with a small read.',
].join(' ')

function takenConnectionNameSet(existingNames: ReadonlyArray<string>) {
	return new Set(
		existingNames
			.map((name) => normalizeProviderKey(name))
			.filter((name) => name.length > 0),
	)
}

export function isTakenConnectionName(
	name: string,
	existingNames: ReadonlyArray<string>,
) {
	const key = normalizeProviderKey(name)
	return Boolean(key && takenConnectionNameSet(existingNames).has(key))
}

export function resolveAddAccountConnectionName(input: {
	name: string
	suggested: string
	existingNames: ReadonlyArray<string>
}): { ok: true; name: string } | { ok: false; error: string } {
	const next = normalizeProviderKey(input.name.trim()) || input.suggested
	if (isTakenConnectionName(next, input.existingNames)) {
		return {
			ok: false,
			error: 'That name is already used by another connection.',
		}
	}
	return { ok: true, name: next }
}

export function nextSuggestedConnectionName(
	slug: string,
	existingNames: ReadonlyArray<string>,
) {
	const taken = takenConnectionNameSet(existingNames)
	const slugKey = normalizeProviderKey(slug)
	if (!slugKey) return slug
	if (!taken.has(slugKey)) return slugKey
	let n = 2
	while (taken.has(`${slugKey}-${n}`)) n += 1
	return `${slugKey}-${n}`
}

const addAccountQueryParam = 'add-account'
export const addAccountAnchorId = 'add-account'

export function isAddAccountFormOpen(href: string) {
	return new URL(href, 'http://localhost').searchParams.has(
		addAccountQueryParam,
	)
}

export function buildAddAccountHref(href: string) {
	const url = new URL(href, 'http://localhost')
	url.searchParams.set(addAccountQueryParam, '1')
	url.hash = addAccountAnchorId
	return `${url.pathname}${url.search}${url.hash}`
}
