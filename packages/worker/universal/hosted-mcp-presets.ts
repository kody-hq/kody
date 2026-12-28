import { orgResourcePath } from './org-pages.ts'

/** Public connection details only. A preset never supplies credentials. */
export type HostedMcpPreset = {
	name: string
	label: string
	url: string
	description: string
	revision: number
	oauthScopes?: Array<string>
	/** Exact local tool names. The provider may grant broader access. */
	allowedTools?: Array<string>
}

// Permission names are distinct, case-sensitive ASCII tokens. Keep displaying
// the reviewed request in order, but match equivalent sets as one choice.
export function hostedMcpPermissionKey(scopes?: ReadonlyArray<string>) {
	return Array.from(scopes ?? [])
		.sort()
		.join(' ')
}

// An explicit null means no limits. A missing or unreadable report cannot
// establish a match. Compare distinct names without changing consent order.
function matchesPermissions(
	saved: ReadonlyArray<string> | null | undefined,
	requested?: ReadonlyArray<string>,
) {
	if (!requested) return saved === null
	if (!saved?.length || saved.length !== requested.length) return false
	const names = new Set(saved)
	return requested.every((name) => names.has(name))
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

export type HostedMcpSetupPreset = HostedMcpPreset & {
	/** The server suggests one free local name without exposing other accounts. */
	suggestedName?: string
}

export function nextHostedMcpName(name: string, names: ReadonlyArray<string>) {
	const taken = new Set(names.map((item) => item.toLowerCase()))
	if (!taken.has(name)) return name
	for (let index = 2; ; index++) {
		const suffix = '-' + index
		const candidate = name.slice(0, 64 - suffix.length) + suffix
		if (!taken.has(candidate)) return candidate
	}
}

/** A name or a matching host alone must never identify a custom destination as official. */
export function resolveHostedMcpSetup(
	prefill: { name: string; url: string; listingRevision?: number },
	preset: HostedMcpSetupPreset | null,
	servers: ReadonlyArray<{
		id: string
		name: string
		url: string
		hostedListing?: string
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
	// Only a stored directory identity proves this is a reviewed connection.
	// A custom server can have the same URL and editable provider label.
	const existing = servers.find(
		(item) =>
			!options?.statusUnavailable &&
			item.url === preset.url &&
			item.hostedListing === preset.name &&
			matchesPermissions(item.allowedTools, preset.allowedTools) &&
			matchesPermissions(
				item.oauthScopes && item.oauthScopes.requested,
				preset.oauthScopes,
			),
	)
	const suggested =
		preset.suggestedName ??
		nextHostedMcpName(
			preset.name,
			servers.map((item) => item.name),
		)
	return {
		preset,
		existingId: existing?.id ?? null,
		alternateName:
			existing || suggested === preset.name ? undefined : suggested,
	}
}
