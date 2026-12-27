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

// The marker keeps an old catalog link out of the custom token form.
// It is not proof of publication. Look up the listing again on add.
export function hostedMcpSetupHref(
	orgSlug: string,
	preset: Pick<HostedMcpPreset, 'name' | 'url' | 'revision'>,
) {
	const params = new URLSearchParams({
		name: preset.name,
		url: preset.url,
		listing: String(preset.revision),
	})
	return orgResourcePath(orgSlug, 'mcp-servers', 'new') + '?' + params
}

/** Keep malformed or ambiguous catalog links marked but ineligible for setup. */
export function readAddServerPrefill(href: string) {
	const params = new URL(href, 'http://localhost').searchParams
	const revisions = params.getAll('listing')
	const value = revisions[0] ?? ''
	const valid =
		revisions.length === 1 &&
		params.getAll('name').length === 1 &&
		params.getAll('url').length === 1 &&
		/^[1-9][0-9]*$/.test(value) &&
		Number.isSafeInteger(Number(value))
	return {
		name: params.get('name')?.trim() ?? '',
		url: params.get('url')?.trim() ?? '',
		...(revisions.length ? { listingRevision: valid ? Number(value) : 0 } : {}),
	}
}

/** A name or a matching host alone must never identify a custom destination as official. */
export function resolveHostedMcpSetup(
	prefill: { name: string; url: string; listingRevision?: number },
	preset: HostedMcpPreset | null,
	servers: ReadonlyArray<{
		id: string
		name: string
		url: string
		oauthScopes?: { requested: Array<string> } | null
		allowedTools?: Array<string> | null
	}>,
	options?: { statusUnavailable: boolean },
) {
	if (
		!preset ||
		preset.name !== prefill.name ||
		preset.url !== prefill.url ||
		(prefill.listingRevision !== undefined &&
			preset.revision !== prefill.listingRevision)
	)
		return undefined
	const existing = servers.find(
		(item) =>
			!options?.statusUnavailable &&
			item.url === preset.url &&
			// Older hubs and unavailable status omit permission fields. Only
			// explicit nulls establish an unrestricted saved connection.
			item.allowedTools === null &&
			item.oauthScopes !== undefined &&
			item.oauthScopes?.requested.join(' ') === preset.oauthScopes?.join(' '),
	)
	const nameTaken =
		!existing && servers.some((item) => item.name === preset.name)
	if (nameTaken && preset.oauthScopes) {
		// A custom form would lose the reviewed request. Keep the listing and
		// choose an unused local name within the server's 64-character limit.
		const taken = new Set(servers.map((item) => item.name))
		for (let index = 2; ; index++) {
			const suffix = '-' + index
			const alternateName = preset.name.slice(0, 64 - suffix.length) + suffix
			if (!taken.has(alternateName))
				return { preset, existingId: null, nameTaken: false, alternateName }
		}
	}
	return { preset, existingId: existing?.id ?? null, nameTaken }
}
