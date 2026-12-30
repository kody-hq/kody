/**
 * The Credentials page on top of the credentials list contract
 * (docs/contributing/contracts/credential-mappings-api.md): labels, the
 * `/account/credentials.json` filters, and the extra fields the website page
 * reads. Nothing here carries a credential value.
 */
import type { TemporaryGrantView } from '#universal/temporary-change.ts'
import {
	type CredentialKind,
	type CredentialListFilters,
	type CredentialListItem,
	type CredentialListItemStatus,
	type CredentialListResponse,
	isCredentialKind,
} from '#universal/credential-contracts.ts'

export function credentialKindLabel(kind: CredentialKind) {
	switch (kind) {
		case 'secret':
			return 'Key'
		case 'oauth':
			return 'OAuth'
		case 'mcp':
			return 'MCP server'
		case 'url':
			return 'URL'
		case 'login':
			return 'Login'
		case 'signing':
			return 'Signing'
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}

export function credentialStatusLabel({
	status,
	kind,
}: {
	status: CredentialListItemStatus
	kind: CredentialKind
}) {
	switch (status) {
		case 'ok':
			// The list reads saved settings. Only the server page checks live access.
			return kind === 'mcp' ? 'Enabled' : 'Ready'
		case 'expired':
			return 'Expired'
		case 'needs_attention':
			return 'Needs attention'
		case 'disabled':
			return 'Disabled'
		case 'disconnected':
			return 'Disconnected'
		default: {
			const exhaustive: never = status
			return exhaustive
		}
	}
}

/**
 * A custom secret provider (vault) binding: it resolves references at run
 * time and is org configuration, not a credential of its own.
 */
export type CredentialProviderBindingItem = {
	id: string
	providerId: string
	provider: string | null
	/** The package that holds the door secret unlocking the vault. */
	packageId: string
	doorSecretName: string
	/** Null means anywhere. Distinct from inject. */
	placement: {
		headers?: true | Array<string>
		query?: true
		path?: true
		body?: true
	} | null
	updatedAt: string
}

/** How one package need relates to a credential. */
export type CredentialNeedFit =
	/** The only candidate, so a run picks it with no mapping. */
	| 'auto'
	/** One of several candidates; a run needs a mapping to pick it. */
	| 'candidate'
	/** Same kind with no provider; it can be mapped, or given a provider. */
	| 'possible'

/** Last-seen timestamps for observe-mode fill placement parts. Never values. */
export type CredentialFillPlacementObservationView = {
	filledLastSeen: Partial<Record<'headers' | 'query' | 'path' | 'body', string>>
	wouldBlockLastSeen: Partial<
		Record<'headers' | 'query' | 'path' | 'body', string>
	>
	updatedAt: string
}

/** What the detail pane adds to a list row. Never a value. */
export type AccountCredentialDetail = {
	pinned?: { appSlug: string; canWrite: boolean }
	memberOAuthAppSlug?: string
	/**
	 * True when the pane degraded before it learned whether this connection is
	 * pinned to a team OAuth app, so Rename stays hidden.
	 */
	renameUnavailable?: true
	id: string
	canApproveRequestProfile?: boolean
	/**
	 * The legacy placeholder that fills this value on its hosts, if any.
	 * Permanent: stored data or clients from before this change still exist.
	 */
	placeholder: string | null
	/** Team orgs a personal credential is granted to. */
	grants: Array<{ orgSlug: string; orgName: string; grantedAt: string }>
	/** True when `grants` could not be read, so an empty list is not "none". */
	grantsUnavailable: boolean
	/** Needs of this org's packages this credential can fill. */
	usage: Array<{
		packageId: string
		kodyId: string
		needKey: string
		fit: CredentialNeedFit
	}>
	/** True when only the first packages were checked for `usage`. */
	usageTruncated: boolean
	/** Checked packages whose published needs could not be read. */
	usageUnreadable: number
	/**
	 * The hosts this org can edit on the website, or null when the kind takes
	 * its hosts some other way, it connects to a built-in app, or it belongs
	 * to another org.
	 */
	hostSettings: CredentialHostSettings | null
	/**
	 * Fill records for this credential (parts filled vs parts refused). Null
	 * when none recorded yet. Display only.
	 */
	fillPlacementObservation: CredentialFillPlacementObservationView | null
	/** Hosts, packages, and placement parts of a Key that expire. Display only. */
	temporaryGrants?: Array<TemporaryGrantView>
}

/** Where a Key or an OAuth connection may be sent. */
export type CredentialHostSettings = {
	/** Hosts the credential's manager can add or remove. */
	hosts: Array<string>
	/** Hosts the credential always allows: an OAuth connection's API base and token hosts. */
	fixedHosts: Array<string>
}

/** `POST /account/credentials.json` `{action: 'setHosts'}` success body. */
export type SetCredentialHostsResponse = CredentialHostSettings & {
	ok: true
	changed: boolean
}

/** The contract response plus what the website page needs to render it. */
/** One local read of a secret by the Kody CLI. Never the value. */
export type CredentialLocalReadView = {
	id: string
	createdAt: string
	who: string | null
	device: string | null
	profile: string | null
	command: 'run' | 'get'
	ip: string | null
	allowed: boolean
	/** Plain-language reason for a refused read. */
	refusal: string | null
}

/** Local reads (ADR 0097) for the secret the detail pane shows. */
export type CredentialLocalReadsView = {
	credentialId: string
	enabled: boolean
	/** True when the signed-in person can turn local reads on or off here. */
	canChange: boolean
	/** Where the owner changes it, when this page cannot. */
	manageHref: string | null
	lastReadAt: string | null
	/** Null when the viewer may not see who read it. */
	reads: Array<CredentialLocalReadView> | null
}

/** One raw RSA signature (or refusal) made with a signing credential. */
export type CredentialRawSignatureView = {
	id: string
	createdAt: string
	who: string | null
	/** How the request reached Kody, e.g. `mcp-oauth` or `session`. */
	via: string | null
	packageId: string | null
	messageBytes: number | null
	signed: boolean
	refusal: string | null
}

/** Raw RSA signing (ADR 0099) for the signing credential the pane shows. */
export type CredentialRawSigningView = {
	credentialId: string
	enabled: boolean
	/** True when the signed-in person owns the credential on the website. */
	canChange: boolean
	/** Where the owner changes it, when this page cannot. */
	manageHref: string | null
	lastSignedAt: string | null
	/** Null when the viewer may not see who signed. */
	signatures: Array<CredentialRawSignatureView> | null
}

/** The list badge for a secret with local reads on. */
export type CredentialLocalReadBadge = { lastReadAt: string | null }

export type CredentialDirectGrant = {
	id: string
	subjectType: 'user' | 'team' | 'profile' | 'org'
	subjectLabel: string
	preset: 'use' | 'contribute' | 'manage' | null
	permissions: Array<string>
}

export type AccountCredentialsResponse = CredentialListResponse & {
	/** Set when the request named a credential (`?selected=<id>`). */
	selected: AccountCredentialDetail | null
	/** Null or absent when the viewer cannot see these grants or they did not load. */
	selectedDirectGrants?: Array<CredentialDirectGrant> | null
	/** Local reads for the selected secret or vault, when it supports them. */
	selectedLocalReads: CredentialLocalReadsView | null
	/**
	 * The selected credential's id when its local reads failed to load, so a
	 * null `selectedLocalReads` is not mistaken for "not supported".
	 */
	selectedLocalReadsUnavailableFor: string | null
	/** Raw RSA signing for the selected signing credential. */
	selectedRawSigning: CredentialRawSigningView | null
	/** The selected credential's id when its raw signing failed to load. */
	selectedRawSigningUnavailableFor: string | null
	/** Secrets and vaults with local reads on, by credential. */
	providerDefaultOptionIds?: Array<string>
	providerDefaults?: Array<{ provider: string; credentialId: string }>
	localReadBadges: Record<string, CredentialLocalReadBadge>
	orgSlug: string
	/** Where the viewer's personal credentials are managed. */
	personalOrgSlug: string | null
	/** True in a team org, where personal credentials can be granted in. */
	teamOrg: boolean
	providers: Array<CredentialProviderBindingItem>
	packages: Array<{ id: string; kodyId: string; name: string }>
}

/** Reads list filters from a query string (`kind` may repeat). */
export function readCredentialListFilters(
	search: URLSearchParams,
): CredentialListFilters {
	const filters: CredentialListFilters = {}
	const q = search.get('q')?.trim()
	if (q) filters.q = q
	const kinds = search.getAll('kind').filter(isCredentialKind)
	if (kinds.length > 0) filters.kinds = kinds
	const scope = search.get('scope')
	if (scope === 'org' || scope === 'personal') filters.scope = scope
	const packageScoped = search.get('packageScoped')
	if (packageScoped === 'true') filters.packageScoped = true
	if (packageScoped === 'false') filters.packageScoped = false
	const locked = search.get('locked')?.trim()
	if (locked === 'true') filters.locked = true
	else if (locked && locked !== 'false') filters.locked = locked
	return filters
}

/** Writes `filters` into `params`, replacing every filter key. */
export function writeCredentialListQuery(
	params: URLSearchParams,
	filters: CredentialListFilters,
) {
	for (const key of ['q', 'kind', 'scope', 'packageScoped', 'locked']) {
		params.delete(key)
	}
	if (filters.q) params.set('q', filters.q)
	for (const kind of filters.kinds ?? []) params.append('kind', kind)
	if (filters.scope) params.set('scope', filters.scope)
	if (filters.packageScoped !== undefined) {
		params.set('packageScoped', String(filters.packageScoped))
	}
	if (filters.locked !== undefined) params.set('locked', String(filters.locked))
}

/** Every whitespace-separated term appears in some field. */
function matchesQuery(item: CredentialListItem, query: string) {
	const haystack = [
		item.name,
		item.provider ?? '',
		item.description,
		item.packageId ?? '',
		...item.hosts,
		...item.lockedToPackageIds,
	]
		.join(' ')
		.toLowerCase()
	return query
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.every((term) => haystack.includes(term))
}

/** Applies the list filters; the page filters live with the same rules. */
export function filterCredentialList(
	items: ReadonlyArray<CredentialListItem>,
	filters: CredentialListFilters,
): Array<CredentialListItem> {
	const query = filters.q?.trim() ?? ''
	return items.filter((item) => {
		if (query && !matchesQuery(item, query)) return false
		if (filters.kinds?.length && !filters.kinds.includes(item.kind)) {
			return false
		}
		if (filters.scope && item.scope !== filters.scope) return false
		if (
			filters.packageScoped !== undefined &&
			(item.packageId !== null) !== filters.packageScoped
		) {
			return false
		}
		if (filters.locked === true && item.lockedToPackageIds.length === 0) {
			return false
		}
		if (
			typeof filters.locked === 'string' &&
			item.packageId !== filters.locked &&
			!item.lockedToPackageIds.includes(filters.locked)
		) {
			return false
		}
		return true
	})
}
