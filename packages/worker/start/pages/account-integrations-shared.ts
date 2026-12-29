import type { TemporaryChangeDraft } from '#universal/temporary-change.ts'
import { createListDetailLinks } from '#client/list-detail-route.ts'
import { matchesSearchQuery } from '#client/search-filter.ts'
import type {
	AccountIntegrationListItem,
	AccountOauthAppListItem,
} from '#universal/loader-data.ts'
import { orgResourcePath, relocateAccountHref } from '#universal/org-pages.ts'

export const integrationsRoute = createListDetailLinks('/account/integrations')

export function oauthAppTitle(app: AccountOauthAppListItem) {
	return app.label?.trim() || app.provider || app.slug
}

export function isBuiltInApp(app: AccountOauthAppListItem) {
	return app.platform === true
}

export function integrationListId(app: AccountOauthAppListItem) {
	return isBuiltInApp(app) ? `platform:${app.slug}` : `user:${app.slug}`
}

function findAppForConnection(
	apps: ReadonlyArray<AccountOauthAppListItem>,
	connection: AccountIntegrationListItem,
) {
	return (
		apps.find(
			(app) =>
				app.slug === connection.appSlug &&
				isBuiltInApp(app) === Boolean(connection.platform),
		) ?? null
	)
}

/** The app's view: every connection stays read-only until one is managed. */
export function buildIntegrationHref(
	app: AccountOauthAppListItem,
	search = '',
	currentHref = '',
) {
	const lane = isBuiltInApp(app) ? 'built-in' : 'apps'
	const path = `/account/integrations/${lane}/${encodeURIComponent(app.slug)}`
	const href = search
		? `${path}?${new URLSearchParams(search).toString()}`
		: path
	return currentHref ? relocateAccountHref(href, currentHref) : href
}

export function accountsConnectedCopy(count: number) {
	if (count === 0) return 'No accounts connected yet.'
	if (count === 1) return '1 account connected.'
	return `${count} accounts connected.`
}

export function connectionLabel(connection: {
	name: string
	accountLabel?: string | null
}) {
	return connection.accountLabel?.trim() || connection.name
}

export function deletedAppCopy(title: string, connectionCount: number) {
	if (connectionCount === 0) return `Deleted ${title}.`
	if (connectionCount === 1) return `Deleted ${title} and 1 account.`
	return `Deleted ${title} and ${connectionCount} accounts.`
}

export type IntegrationUsageDraft = {
	usageMode: 'any' | 'packages'
	allowedPackageIds: Array<string>
	/** How long the packages this save adds stay; unset means until removed. */
	expiration?: TemporaryChangeDraft
}

export type IntegrationsSelection =
	| { kind: 'list' | 'approval' }
	| { kind: 'app'; appSlug: string; builtIn: boolean }
	| { kind: 'connection'; connectionName: string }

export function resolveIntegrationsSelection(input: {
	selection: IntegrationsSelection
	apps: ReadonlyArray<AccountOauthAppListItem>
	integrations: ReadonlyArray<AccountIntegrationListItem>
}) {
	if (input.selection.kind === 'app') {
		const { appSlug, builtIn } = input.selection
		const app =
			input.apps.find(
				(entry) => entry.slug === appSlug && isBuiltInApp(entry) === builtIn,
			) ?? null
		return {
			selectedApp: app,
			managedConnectionName: null as string | null,
			missingKind: app ? null : ('integration' as const),
		}
	}
	const connectionName =
		input.selection.kind === 'connection'
			? input.selection.connectionName
			: null
	if (connectionName == null) {
		return {
			selectedApp: null,
			managedConnectionName: null,
			missingKind: null,
		}
	}
	const connection = input.integrations.find(
		(entry) => entry.name === connectionName,
	)
	const app = connection
		? findAppForConnection(input.apps, connection)
		: (input.apps.find((entry) =>
				entry.connections.some((ref) => ref.name === connectionName),
			) ?? null)
	return {
		selectedApp: app,
		managedConnectionName: connectionName,
		missingKind: app ? null : ('connection' as const),
	}
}

export function filterOauthApps(
	apps: ReadonlyArray<AccountOauthAppListItem>,
	query: string,
) {
	return apps.filter((app) =>
		matchesSearchQuery(query, [
			app.slug,
			app.provider,
			app.label,
			app.clientId,
			app.tokenUrl,
			app.authorizeUrl,
			app.apiBaseUrl,
			...app.connections.map((connection) => connection.name),
			...app.connections.map((connection) => connection.accountLabel),
		]),
	)
}

export function formatList(values: Array<string> | null | undefined) {
	if (!values || values.length === 0) return 'None'
	return values.join(', ')
}

export function formatOptional(value: string | null | undefined) {
	return value?.trim() ? value : 'None'
}

export type ConnectionStatusLabel =
	| 'Needs you'
	| 'Service issue'
	| 'Connected'
	| 'Needs setup'

export function connectActionLabel(status: ConnectionStatusLabel) {
	if (status === 'Needs setup') return 'Connect'
	return 'Reconnect'
}

export function connectionStatusLabel(integration: AccountIntegrationListItem) {
	const failure = integration.lastAuthFailure
	if (failure) {
		return failure.who === 'you' ? 'Needs you' : 'Service issue'
	}
	return integration.authorization?.authorizeUrl ? 'Connected' : 'Needs setup'
}

export type OauthAppStatusLabel = ConnectionStatusLabel | 'Not connected'

/** One status for an integration row: the connection that most needs attention wins. */
export function oauthAppStatusLabel(
	app: Pick<AccountOauthAppListItem, 'connections'>,
	integrations: ReadonlyArray<AccountIntegrationListItem>,
): OauthAppStatusLabel {
	if (app.connections.length === 0) return 'Not connected'
	const statuses = new Set(
		app.connections.map((ref) => {
			const connection = integrations.find((entry) => entry.name === ref.name)
			return connection ? connectionStatusLabel(connection) : 'Needs setup'
		}),
	)
	for (const status of ['Needs you', 'Service issue', 'Connected'] as const) {
		if (statuses.has(status)) return status
	}
	return 'Needs setup'
}

/** The OAuth connections in the Credentials list, narrowed to one name when given. */
export function credentialsConnectionsHref(orgSlug: string, name?: string) {
	const search = new URLSearchParams({ kind: 'oauth' })
	if (name) search.set('q', name)
	return `${orgResourcePath(orgSlug, 'credentials')}?${search}`
}

export function shouldShowReconnectAction(
	integration: AccountIntegrationListItem,
) {
	if (!integration.lastAuthFailure) return true
	return integration.lastAuthFailure.who === 'you'
}

export function hostFromUrl(url: string | null | undefined) {
	if (!url) return null
	try {
		return new URL(url).hostname || null
	} catch {
		return null
	}
}
