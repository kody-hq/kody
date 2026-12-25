import { orgResourcePath } from './org-pages.ts'

/** Public connection details only. A preset never supplies credentials. */
export type HostedMcpPreset = {
	name: string
	label: string
	url: string
	description: string
	revision: number
	oauthScopes?: Array<string>
}

// Both the browser and callers of integrationPlatformAppList hand off to
// the same reviewed setup screen. A URL alone never establishes trust.
export function hostedMcpSetupHref(
	orgSlug: string,
	preset: Pick<HostedMcpPreset, 'name' | 'url'>,
) {
	const params = new URLSearchParams({ name: preset.name, url: preset.url })
	return orgResourcePath(orgSlug, 'mcp-servers', 'new') + '?' + params
}

/** The add-server form's starting `name` and `url`, from a credential creation link. */
export function readAddServerPrefill(href: string) {
	const params = new URL(href, 'http://localhost').searchParams
	return {
		name: params.get('name')?.trim() ?? '',
		url: params.get('url')?.trim() ?? '',
	}
}

/** A name or a matching host alone must never identify a custom destination as official. */
export function resolveHostedMcpSetup(
	prefill: { name: string; url: string },
	preset: HostedMcpPreset | null,
	servers: ReadonlyArray<{
		id: string
		name: string
		url: string
		oauthScopes?: { requested: Array<string> }
	}>,
) {
	if (!preset || preset.name !== prefill.name || preset.url !== prefill.url)
		return undefined
	// An older connection at the same address might have a much wider grant.
	// An unknown request must never count as a match for a limited listing.
	const existing = servers.find(
		(item) =>
			item.url === preset.url &&
			(!preset.oauthScopes ||
				item.oauthScopes?.requested.join(' ') === preset.oauthScopes.join(' ')),
	)
	const nameTaken =
		!existing && servers.some((item) => item.name === preset.name)
	if (nameTaken) {
		// Keep the reviewed provider and permissions for package matching and
		// choose an unused local name within the server's 64-character limit.
		const taken = new Set(servers.map((item) => item.name))
		for (let index = 2; ; index++) {
			const suffix = '-' + index
			const alternateName = preset.name.slice(0, 64 - suffix.length) + suffix
			if (!taken.has(alternateName))
				return { preset, existingId: null, alternateName }
		}
	}
	return { preset, existingId: existing?.id ?? null, alternateName: undefined }
}
