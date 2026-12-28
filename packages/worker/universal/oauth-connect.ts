import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'

type ConnectOauthChooserKind = 'connection' | 'platform' | 'org-app'

export type ConnectOauthChooserOption = {
	id: string
	href: string
	label: string
	detail: string
	providerKey: string
	logoPath: string | null
	autoLogoPath: string | null
	catalogLogoPath: string | null
	kind: ConnectOauthChooserKind
}

/**
 * A discoverable (enabled + published) platform app, as the discovery
 * surfaces see it. Only the server decides discoverability; this shape
 * carries no draft or disabled apps.
 */
export type ConnectablePlatformApp = {
	slug: string
	label: string
	provider: string
	logoPath: string | null
	catalogLogoPath: string | null
}

/** A connectable built-in as rendered on onboarding and account integrations. */
export type PlatformIntegrationCatalogItem = ConnectablePlatformApp & {
	/** Operator-authored note (limitations, scope caveats), when present. */
	description: string | null
	connectHref: string
}

export type OAuthCallback =
	| { kind: 'none' }
	| { kind: 'error'; error: string; description: string | null }
	| { kind: 'success'; code: string; state: string | null }

export function readConnectOauthCallback(
	params: URLSearchParams,
): OAuthCallback {
	const error = params.get('error')
	const description = params.get('error_description')
	if (error) return { kind: 'error', error, description }
	// Some authorization servers return a negative result without an OAuth
	// error. Never attempt an exchange when the provider reported failure.
	if (params.get('success') === '0')
		return { kind: 'error', error: 'access_denied', description }
	const code = params.get('code')
	if (!code) return { kind: 'none' }
	return { kind: 'success', code, state: params.get('state') }
}

export function isConnectOauthCallbackUrl(url: URL): boolean {
	return readConnectOauthCallback(url.searchParams).kind !== 'none'
}

export function buildConnectOauthHref(input: {
	name: string
	appSlug?: string
	platformSlug?: string
	/** Creation / team handoff org; omitted for signup-org visits. */
	orgSlug?: string | null
	/** `personal`: connect your own account through the org's `appSlug`. */
	mode?: 'personal'
}): string {
	const params = new URLSearchParams({ provider: input.name })
	const appSlug = input.appSlug?.trim()
	if (appSlug) {
		params.set('app', appSlug)
	}
	const platformSlug = input.platformSlug?.trim()
	if (platformSlug) {
		params.set('platform', platformSlug)
	}
	const orgSlug = input.orgSlug?.trim()
	if (orgSlug) {
		params.set('org', orgSlug)
	}
	if (input.mode) {
		params.set('mode', input.mode)
	}
	return `/connect/oauth?${params.toString()}`
}

/**
 * The connection name may differ from the app slug when that name is taken.
 * `platform=` tells the lookup to resolve the discoverable platform app
 * instead of a bring-your-own record.
 */
export function buildPlatformConnectOauthHref(
	slug: string,
	orgSlug?: string | null,
	connectionName = slug,
): string {
	const params = new URLSearchParams({
		provider: connectionName,
		platform: slug,
	})
	const org = orgSlug?.trim()
	if (org) params.set('org', org)
	return `/connect/oauth?${params.toString()}`
}

function unusedName(slug: string, taken: ReadonlySet<string>) {
	const key = normalizeProviderKey(slug)
	if (!key) return slug
	if (!taken.has(key)) return key
	let n = 2
	while (taken.has(key + '-' + n)) n += 1
	return key + '-' + n
}

export function nextSuggestedConnectionName(
	slug: string,
	existingNames: ReadonlyArray<string>,
) {
	return unusedName(slug, new Set(existingNames.map(normalizeProviderKey)))
}

/** Skip connected apps. An unrelated saved name must never hide a direct sign-in or reopen another account. */
export function selectConnectablePlatformApps<
	TApp extends { slug: string },
>(input: {
	platformApps: ReadonlyArray<TApp>
	reservedNames?: ReadonlyArray<string>
	connections: ReadonlyArray<{
		name: string
		platform: boolean
		appSlug: string
	}>
}) {
	const takenNames = new Set(
		[
			...input.connections.map((connection) => connection.name),
			...(input.reservedNames ?? []),
		].map(normalizeProviderKey),
	)
	const connectedPlatformSlugs = new Set(
		input.connections
			.filter((connection) => connection.platform)
			.map((connection) => connection.appSlug),
	)
	const available = input.platformApps.filter(
		(app) => !connectedPlatformSlugs.has(app.slug),
	)
	// Keep every free canonical name for its own app, even when it looks
	// like a numbered alternative for a service earlier in the list.
	const reserved = new Set(
		available.map((app) => normalizeProviderKey(app.slug)),
	)
	const unavailable = new Set([...takenNames, ...reserved])
	return available.map((app) => {
		const key = normalizeProviderKey(app.slug)
		const connectionName = takenNames.has(key)
			? unusedName(app.slug, unavailable)
			: key || app.slug
		takenNames.add(connectionName)
		unavailable.add(connectionName)
		return { app, connectionName }
	})
}

export function buildConnectOauthChooserOptions(input: {
	connections: ReadonlyArray<{
		name: string
		label: string
		providerKey: string
		logoPath: string | null
		autoLogoPath: string | null
		catalogLogoPath: string | null
		platform: boolean
		/** Platform connections only: the app is enabled + published. */
		platformDiscoverable?: boolean
		appSlug: string
		canDrive: boolean
	}>
	platformApps: ReadonlyArray<ConnectablePlatformApp>
	reservedNames?: ReadonlyArray<string>
	/** The org's OAuth apps a member may connect their own account through. */
	orgApps?: ReadonlyArray<{
		slug: string
		label: string
		providerKey: string
		logoPath: string | null
		autoLogoPath: string | null
		catalogLogoPath: string | null
	}>
	/** When set, every chooser link keeps this org through SSR and writes. */
	orgSlug?: string | null
}): Array<ConnectOauthChooserOption> {
	const orgSlug = input.orgSlug?.trim() || null
	const orgAppOptions = orgSlug
		? (input.orgApps ?? []).map((app) => ({
				id: `org-app:${app.slug}`,
				href: buildConnectOauthHref({
					name: app.slug,
					appSlug: app.slug,
					orgSlug,
					mode: 'personal',
				}),
				label: app.label,
				detail: "Connect your own account through this org's app",
				providerKey: normalizeProviderKey(app.providerKey) || app.slug,
				logoPath: app.logoPath,
				autoLogoPath: app.autoLogoPath,
				catalogLogoPath: app.catalogLogoPath,
				kind: 'org-app' as const,
			}))
		: []
	const connectionOptions = input.connections
		.filter((connection) => connection.canDrive)
		.map((connection) => {
			const providerKey =
				normalizeProviderKey(connection.providerKey) || connection.name
			const builtInReconnect =
				connection.platform && connection.platformDiscoverable === true
			return {
				id: `connection:${connection.name}`,
				// Draft/disabled built-in connections reconnect bring-your-own,
				// so their href carries no `app=` that would look like a
				// built-in slug. Discoverable ones reconnect through the
				// built-in lane by connection name.
				href: buildConnectOauthHref({
					name: connection.name,
					appSlug: connection.platform ? undefined : connection.appSlug,
					orgSlug,
				}),
				label: connection.label,
				detail: builtInReconnect
					? 'Reconnect this built-in account'
					: connection.platform
						? 'Set up your own OAuth app to reconnect'
						: 'Reconnect your OAuth app',
				providerKey,
				logoPath: connection.logoPath,
				autoLogoPath: connection.autoLogoPath,
				catalogLogoPath: connection.catalogLogoPath,
				kind: 'connection' as const,
			}
		})
	const platformOptions = selectConnectablePlatformApps({
		platformApps: input.platformApps,
		reservedNames: input.reservedNames,
		connections: input.connections,
	}).map(({ app, connectionName }) => ({
		id: `platform:${app.slug}`,
		href: buildPlatformConnectOauthHref(app.slug, orgSlug, connectionName),
		label: app.label,
		detail: "Connect with Kody's built-in app",
		providerKey: normalizeProviderKey(app.provider) || app.slug,
		logoPath: app.logoPath,
		autoLogoPath: null,
		catalogLogoPath: app.catalogLogoPath,
		kind: 'platform' as const,
	}))
	return [...orgAppOptions, ...connectionOptions, ...platformOptions]
}
