import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	d1,
	outbound,
	type OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import { integrationAppOwnerSql } from './connected.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import {
	parseJsonStringArray,
	parseJsonWithFallback,
} from '@kody-internal/shared/json-parsing.ts'
import {
	isIntegrationAuthFailureReason,
	type IntegrationAuthFailureReason,
} from '#universal/connection-trouble.ts'
import {
	parseAllowedPackages,
	stringifyAllowedPackages,
} from '#mcp/secrets/allowed-packages.ts'
import {
	normalizeIntegrationUsageMode,
	type IntegrationUsageMode,
} from './usage-mode.ts'
import {
	mapPlatformOauthAppRow,
	type PlatformOauthAppRow,
} from './platform-apps.ts'
import {
	isIntegrationRefreshPolicy,
	type IntegrationRefreshPolicy,
} from './refresh-policy.ts'
import { credentialGrantCleanupStatements } from '#worker/credentials/credential-grant-cleanup.ts'
import {
	type CredentialFillPlacement,
	defaultNewCredentialFillPlacement,
	readCredentialFillPlacement,
	serializeCredentialFillPlacement,
} from '#worker/credentials/fill-placement.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	grantedScopesSourceValues,
	type GrantedScopes,
} from '#worker/integrations/granted-scopes.ts'
import type {
	JoinedIntegration,
	UserIntegrationConnection,
	UserIntegrationRow,
	UserOauthApp,
	UserOauthAppRow,
	UserOauthAppWithConnectionCount,
} from './types.ts'

type NullablePrefixed<TRow, TPrefix extends string> = {
	[Key in keyof TRow & string as `${TPrefix}${Key}`]: TRow[Key] | null
}

type JoinedIntegrationRow = NullablePrefixed<UserOauthAppRow, 'a_'> &
	NullablePrefixed<PlatformOauthAppRow, 'p_'> & {
		user_id: string
		connection_id: string
		connection_name: string
		app_slug: string | null
		platform_app_slug: string | null
		app_owner_id: string | null
		account_label: string | null
		description: string
		scopes_json: string
		required_hosts_json: string
		usage_mode: string | null
		allowed_packages_json: string | null
		connected_at: string | null
		token_refreshed_at: string | null
		auth_failed_at: string | null
		auth_failed_reason: string | null
		auth_failed_provider_error: string | null
		auth_failed_provider_description: string | null
		auth_failed_http_status: number | null
		auth_failed_reconnectable: number | null
		refresh_policy: string | null
		granted_scopes_json: string | null
		granted_scopes_source: string | null
		granted_scopes_checked_at: string | null
		connection_created_at: string
		connection_updated_at: string
	}

type UserOauthAppWithCountRow = UserOauthAppRow & {
	connection_count: number
}

const appSelectColumns = `
	user_id, slug, provider, label, client_id,
	CASE
		WHEN client_secret_encrypted IS NOT NULL
			AND TRIM(client_secret_encrypted) != ''
		THEN 1
		ELSE 0
	END AS has_client_secret,
	token_url, authorize_url, device_authorization_url, api_base_url, flow,
	use_pkce, token_exchange_style, scope_separator, extra_authorize_params_json,
	logo_key, logo_content_type, logo_source, favicon_source_host, created_at,
	updated_at
`

const joinedSelectColumns = `
	i.user_id AS user_id,
	a.user_id AS a_user_id,
	a.slug AS a_slug,
	a.provider AS a_provider,
	a.label AS a_label,
	a.client_id AS a_client_id,
	CASE
		WHEN a.client_secret_encrypted IS NOT NULL
			AND TRIM(a.client_secret_encrypted) != ''
		THEN 1
		ELSE 0
	END AS a_has_client_secret,
	a.token_url AS a_token_url,
	a.authorize_url AS a_authorize_url,
	a.device_authorization_url AS a_device_authorization_url,
	a.api_base_url AS a_api_base_url,
	a.flow AS a_flow,
	a.use_pkce AS a_use_pkce,
	a.token_exchange_style AS a_token_exchange_style,
	a.scope_separator AS a_scope_separator,
	a.extra_authorize_params_json AS a_extra_authorize_params_json,
	a.logo_key AS a_logo_key,
	a.logo_content_type AS a_logo_content_type,
	a.logo_source AS a_logo_source,
	a.favicon_source_host AS a_favicon_source_host,
	a.created_at AS a_created_at,
	a.updated_at AS a_updated_at,
	p.slug AS p_slug,
	p.provider AS p_provider,
	p.label AS p_label,
	p.description AS p_description,
	p.client_id AS p_client_id,
	p.client_secret_encrypted AS p_client_secret_encrypted,
	p.token_url AS p_token_url,
	p.authorize_url AS p_authorize_url,
	p.device_authorization_url AS p_device_authorization_url,
	p.api_base_url AS p_api_base_url,
	p.flow AS p_flow,
	p.use_pkce AS p_use_pkce,
	p.token_exchange_style AS p_token_exchange_style,
	p.scope_separator AS p_scope_separator,
	p.extra_authorize_params_json AS p_extra_authorize_params_json,
	p.allowed_scopes_json AS p_allowed_scopes_json,
	p.default_scopes_json AS p_default_scopes_json,
	p.required_hosts_json AS p_required_hosts_json,
	p.enabled AS p_enabled,
	p.visibility AS p_visibility,
	p.logo_key AS p_logo_key,
	p.logo_content_type AS p_logo_content_type,
	p.created_at AS p_created_at,
	p.updated_at AS p_updated_at,
	i.id AS connection_id,
	i.name AS connection_name,
	i.app_slug AS app_slug,
	i.platform_app_slug AS platform_app_slug,
	i.app_owner_id AS app_owner_id,
	i.account_label AS account_label,
	i.description AS description,
	i.scopes_json AS scopes_json,
	i.required_hosts_json AS required_hosts_json,
	i.usage_mode AS usage_mode,
	i.allowed_packages_json AS allowed_packages_json,
	i.connected_at AS connected_at,
	i.token_refreshed_at AS token_refreshed_at,
	i.auth_failed_at AS auth_failed_at,
	i.auth_failed_reason AS auth_failed_reason,
	i.auth_failed_provider_error AS auth_failed_provider_error,
	i.auth_failed_provider_description AS auth_failed_provider_description,
	i.auth_failed_http_status AS auth_failed_http_status,
	i.auth_failed_reconnectable AS auth_failed_reconnectable,
	i.refresh_policy AS refresh_policy,
	i.granted_scopes_json AS granted_scopes_json,
	i.granted_scopes_source AS granted_scopes_source,
	i.granted_scopes_checked_at AS granted_scopes_checked_at,
	i.created_at AS connection_created_at,
	i.updated_at AS connection_updated_at
`

const joinedFromClause = `
	FROM user_integrations i
	LEFT JOIN user_oauth_apps a
		ON a.user_id = ${integrationAppOwnerSql('i')} AND a.slug = i.app_slug${andLiveDeletedAtSql('a')}
	LEFT JOIN platform_oauth_apps p
		ON p.slug = i.platform_app_slug
`

export const listJoinedIntegrationsForUser = Effect.fn(
	'integrations.repo.listJoinedIntegrationsForUser',
)(function* (input: { db: D1Database; userId: string }) {
	const result = yield* d1('integrations.repo.listJoined', () =>
		input.db
			.prepare(
				`SELECT ${joinedSelectColumns}
			${joinedFromClause}
			WHERE i.user_id = ?${andLiveDeletedAtSql('i')}
			ORDER BY i.name ASC`,
			)
			.bind(input.userId)
			.all<JoinedIntegrationRow>(),
	)
	// Skip orphan OAuth/platform joins so one soft-deleted app cannot fail
	// the whole list (search, account UI, waiting probe). Single-get still
	// throws via mapJoinedRow so callers learn the connection is broken.
	const joined: Array<JoinedIntegration> = []
	for (const row of result.results ?? []) {
		if (isOrphanJoinedRow(row)) continue
		joined.push(mapJoinedRow(row))
	}
	return joined
})

export const getJoinedIntegrationByName = Effect.fn(
	'integrations.repo.getJoinedIntegrationByName',
)(function* (input: { db: D1Database; userId: string; name: string }) {
	const row = yield* d1('integrations.repo.getJoinedByName', () =>
		input.db
			.prepare(
				`SELECT ${joinedSelectColumns}
			${joinedFromClause}
			WHERE i.user_id = ? AND i.name = ?${andLiveDeletedAtSql('i')}
			LIMIT 1`,
			)
			.bind(input.userId, input.name)
			.first<JoinedIntegrationRow>(),
	)
	return row ? mapJoinedRow(row) : null
})

export const getOauthAppBySlug = Effect.fn(
	'integrations.repo.getOauthAppBySlug',
)(function* (input: { db: D1Database; userId: string; slug: string }) {
	const row = yield* d1('integrations.repo.getOauthAppBySlug', () =>
		input.db
			.prepare(
				`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ? AND slug = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
			)
			.bind(input.userId, input.slug)
			.first<UserOauthAppRow>(),
	)
	return row ? mapOauthAppRow(row) : null
})

export const listOauthAppsByProvider = Effect.fn(
	'integrations.repo.listOauthAppsByProvider',
)(function* (input: { db: D1Database; userId: string; provider: string }) {
	const result = yield* d1('integrations.repo.listOauthAppsByProvider', () =>
		input.db
			.prepare(
				`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ? AND provider = ?${andLiveDeletedAtSql()}
			ORDER BY slug ASC`,
			)
			.bind(input.userId, input.provider)
			.all<UserOauthAppRow>(),
	)
	return (result.results ?? []).map(mapOauthAppRow)
})

export const findOauthAppByClientCredentials = Effect.fn(
	'integrations.repo.findOauthAppByClientCredentials',
)(function* (input: { db: D1Database; userId: string; clientId: string }) {
	const row = yield* d1(
		'integrations.repo.findOauthAppByClientCredentials',
		() =>
			input.db
				.prepare(
					`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ?
				AND client_id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
				)
				.bind(input.userId, input.clientId)
				.first<UserOauthAppRow>(),
	)
	return row ? mapOauthAppRow(row) : null
})

/** Apps whose token endpoint and client id both match: who a stored secret may go to. */
export const listOauthAppsByTokenEndpoint = Effect.fn(
	'integrations.repo.listOauthAppsByTokenEndpoint',
)(function* (input: {
	db: D1Database
	userId: string
	clientId: string
	tokenUrl: string
}) {
	const result = yield* d1(
		'integrations.repo.listOauthAppsByTokenEndpoint',
		() =>
			input.db
				.prepare(
					`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ?
				AND client_id = ?
				AND token_url = ?${andLiveDeletedAtSql()}
			ORDER BY slug ASC`,
				)
				.bind(input.userId, input.clientId, input.tokenUrl)
				.all<UserOauthAppRow>(),
	)
	return (result.results ?? []).map(mapOauthAppRow)
})

/** Match an app only when the full app-level tuple agrees (not just credentials). */
export const findOauthAppByAppTuple = Effect.fn(
	'integrations.repo.findOauthAppByAppTuple',
)(function* (input: {
	db: D1Database
	userId: string
	clientId: string
	tokenUrl: string
	authorizeUrl: string | null
	deviceAuthorizationUrl: string | null
	apiBaseUrl: string | null
	flow: UserOauthAppRow['flow']
	usePkce: number | null
	tokenExchangeStyle: UserOauthAppRow['token_exchange_style']
	scopeSeparator: string | null
	extraAuthorizeParamsJson: string
}) {
	const row = yield* d1('integrations.repo.findOauthAppByAppTuple', () =>
		input.db
			.prepare(
				`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ?
				AND client_id = ?
				AND token_url = ?
				AND authorize_url IS ?
				AND device_authorization_url IS ?
				AND api_base_url IS ?
				AND flow = ?
				AND use_pkce IS ?
				AND token_exchange_style IS ?
				AND scope_separator IS ?
				AND extra_authorize_params_json = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
			)
			.bind(
				input.userId,
				input.clientId,
				input.tokenUrl,
				input.authorizeUrl,
				input.deviceAuthorizationUrl,
				input.apiBaseUrl,
				input.flow,
				input.usePkce,
				input.tokenExchangeStyle,
				input.scopeSeparator,
				input.extraAuthorizeParamsJson,
			)
			.first<UserOauthAppRow>(),
	)
	return row ? mapOauthAppRow(row) : null
})

export const listOauthAppsWithConnectionCounts = Effect.fn(
	'integrations.repo.listOauthAppsWithConnectionCounts',
)(function* (input: { db: D1Database; userId: string }) {
	const result = yield* d1(
		'integrations.repo.listOauthAppsWithConnectionCounts',
		() =>
			input.db
				.prepare(
					`SELECT
				a.user_id, a.slug, a.provider, a.label, a.client_id,
				CASE
					WHEN a.client_secret_encrypted IS NOT NULL
						AND TRIM(a.client_secret_encrypted) != ''
					THEN 1
					ELSE 0
				END AS has_client_secret,
				a.token_url, a.authorize_url, a.device_authorization_url,
				a.api_base_url, a.flow, a.use_pkce, a.token_exchange_style,
				a.scope_separator, a.extra_authorize_params_json,
				a.logo_key, a.logo_content_type, a.logo_source,
				a.favicon_source_host, a.created_at, a.updated_at,
				(
					SELECT count(*)
					FROM user_integrations i
					WHERE i.app_owner_id = a.user_id AND i.app_slug = a.slug
				) AS connection_count
			FROM user_oauth_apps a
			WHERE a.user_id = ?${andLiveDeletedAtSql()}
			ORDER BY a.slug ASC`,
				)
				.bind(input.userId)
				.all<UserOauthAppWithCountRow>(),
	)
	return (result.results ?? []).map((row): UserOauthAppWithConnectionCount => ({
		...mapOauthAppRow(row),
		connectionCount: Number(row.connection_count),
	}))
})

/** The name of a member's live connection pinned to an org app, if any. */
export const getPinnedConnectionName = Effect.fn(
	'integrations.repo.getPinnedConnectionName',
)(function* (input: {
	db: D1Database
	userId: string
	appOwnerId: string
	appSlug: string
}) {
	const row = yield* d1('integrations.repo.getPinnedConnectionName', () =>
		input.db
			.prepare(
				`SELECT name FROM user_integrations
			WHERE user_id = ? AND app_owner_id = ? AND app_slug = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.appOwnerId, input.appSlug)
			.first<{ name: string }>(),
	)
	return row?.name ?? null
})

export const countConnectionsForApp = Effect.fn(
	'integrations.repo.countConnectionsForApp',
)(function* (input: { db: D1Database; userId: string; appSlug: string }) {
	const row = yield* d1('integrations.repo.countConnectionsForApp', () =>
		input.db
			.prepare(
				`SELECT count(*) AS count
			FROM user_integrations
			WHERE app_owner_id = ? AND app_slug = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.appSlug)
			.first<{ count: number }>(),
	)
	return Number(row?.count ?? 0)
})

/**
 * A stored client secret belongs to the client id and token URL it was saved
 * with; changing either drops it so it can never reach another endpoint.
 */
const keepSecretWhenSameEndpointSql = `CASE
	WHEN user_oauth_apps.client_id = excluded.client_id
		AND user_oauth_apps.token_url = excluded.token_url
	THEN user_oauth_apps.client_secret_encrypted
	ELSE NULL
END`

export const upsertOauthApp = Effect.fn('integrations.repo.upsertOauthApp')(
	function* (input: {
		db: D1Database
		row: Omit<
			UserOauthAppRow,
			| 'created_at'
			| 'updated_at'
			| 'logo_key'
			| 'logo_content_type'
			| 'logo_source'
			| 'favicon_source_host'
		> & {
			created_at?: string
			updated_at?: string
		}
	}) {
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		yield* d1('integrations.repo.upsertOauthApp', () =>
			input.db
				.prepare(
					`INSERT INTO user_oauth_apps (
				user_id, slug, provider, label, client_id,
				token_url, authorize_url, device_authorization_url, api_base_url,
				flow, use_pkce, token_exchange_style, scope_separator,
				extra_authorize_params_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, slug)
			DO UPDATE SET
				client_secret_encrypted = ${keepSecretWhenSameEndpointSql},
				provider = excluded.provider,
				label = excluded.label,
				client_id = excluded.client_id,
				token_url = excluded.token_url,
				authorize_url = excluded.authorize_url,
				device_authorization_url = excluded.device_authorization_url,
				api_base_url = excluded.api_base_url,
				flow = excluded.flow,
				use_pkce = excluded.use_pkce,
				token_exchange_style = excluded.token_exchange_style,
				scope_separator = excluded.scope_separator,
				extra_authorize_params_json = excluded.extra_authorize_params_json,
				updated_at = excluded.updated_at`,
				)
				.bind(
					input.row.user_id,
					input.row.slug,
					input.row.provider,
					input.row.label,
					input.row.client_id,
					input.row.token_url,
					input.row.authorize_url,
					input.row.device_authorization_url,
					input.row.api_base_url,
					input.row.flow,
					input.row.use_pkce,
					input.row.token_exchange_style,
					input.row.scope_separator,
					input.row.extra_authorize_params_json,
					input.row.created_at ?? now,
					input.row.updated_at ?? now,
				)
				.run(),
		)
	},
)

export const updateOauthAppClientCredentials = Effect.fn(
	'integrations.repo.updateOauthAppClientCredentials',
)(function* (input: {
	db: D1Database
	userId: string
	slug: string
	clientId: string
	/** Written with the new client id; otherwise a changed client id drops the old secret. */
	clientSecretEncrypted?: string
	updatedAt?: string
}) {
	const updatedAt =
		input.updatedAt ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'integrations.repo.updateOauthAppClientCredentials',
		() =>
			input.db
				.prepare(
					`UPDATE user_oauth_apps
			SET client_secret_encrypted = COALESCE(?, CASE
					WHEN client_id = ? THEN client_secret_encrypted
					ELSE NULL
				END),
				client_id = ?,
				updated_at = ?
			WHERE user_id = ? AND slug = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.clientSecretEncrypted ?? null,
					input.clientId,
					input.clientId,
					updatedAt,
					input.userId,
					input.slug,
				)
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export const deleteOauthApp = Effect.fn('integrations.repo.deleteOauthApp')(
	function* (input: { db: D1Database; userId: string; slug: string }) {
		const result = yield* d1('integrations.repo.deleteOauthApp', () =>
			input.db
				.prepare(
					`DELETE FROM user_oauth_apps
			WHERE user_id = ? AND slug = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId, input.slug)
				.run(),
		)
		return (result.meta.changes ?? 0) > 0
	},
)

/** Fill placement for an integration connection; null means anywhere. */
export const getIntegrationFillPlacement = Effect.fn(
	'integrations.repo.getIntegrationFillPlacement',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
}): Effect.fn.Return<CredentialFillPlacement | null, OutboundCallError> {
	const row = yield* d1('integrations.repo.getIntegrationFillPlacement', () =>
		input.db
			.prepare(
				`SELECT placement_json FROM user_integrations
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
			)
			.bind(input.userId, input.name)
			.first<{ placement_json: string | null }>(),
	)
	return readCredentialFillPlacement(row?.placement_json)
})

export const upsertIntegrationConnection = Effect.fn(
	'integrations.repo.upsertIntegrationConnection',
)(function* (input: {
	db: D1Database
	row: Omit<UserIntegrationRow, 'id' | 'created_at' | 'updated_at'> & {
		created_at?: string
		updated_at?: string
	}
	/**
	 * Org that owns `app_slug` when it is not `row.user_id`: a personal
	 * connection made through that org's app, pinned to it (ADR 0068).
	 */
	appOwnerId?: string | null
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('integrations.repo.upsertIntegrationConnection', () =>
		input.db
			.prepare(
				`INSERT INTO user_integrations (
				user_id, name, app_slug, platform_app_slug, account_label, description,
				scopes_json, required_hosts_json, connected_at, token_refreshed_at,
				created_at, updated_at, provider, placement_json, app_owner_id
			) VALUES (
				?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
				COALESCE(
					(SELECT provider FROM platform_oauth_apps WHERE slug = ?4),
					(SELECT provider FROM user_oauth_apps
						WHERE user_id = COALESCE(?14, ?1) AND slug = ?3)
				),
				?13,
				CASE WHEN ?3 IS NULL THEN NULL ELSE COALESCE(?14, ?1) END
			)
			ON CONFLICT(user_id, name)
			DO UPDATE SET
				app_owner_id = excluded.app_owner_id,
				app_slug = excluded.app_slug,
				platform_app_slug = excluded.platform_app_slug,
				provider = excluded.provider,
				account_label = excluded.account_label,
				description = excluded.description,
				scopes_json = excluded.scopes_json,
				required_hosts_json = excluded.required_hosts_json,
				connected_at = excluded.connected_at,
				token_refreshed_at = excluded.token_refreshed_at,
				updated_at = excluded.updated_at`,
			)
			.bind(
				input.row.user_id,
				input.row.name,
				input.row.app_slug,
				input.row.platform_app_slug,
				input.row.account_label,
				input.row.description,
				input.row.scopes_json,
				input.row.required_hosts_json,
				input.row.connected_at,
				input.row.token_refreshed_at,
				input.row.created_at ?? now,
				input.row.updated_at ?? now,
				serializeCredentialFillPlacement(defaultNewCredentialFillPlacement),
				input.appOwnerId ?? null,
			)
			.run(),
	)
})

export const addPlatformIntegrationRequiredHosts = Effect.fn(
	'integrations.repo.addPlatformIntegrationRequiredHosts',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	hosts: Array<string>
}) {
	yield* d1('integrations.repo.addPlatformIntegrationRequiredHosts', () =>
		input.db
			.prepare(
				`UPDATE user_integrations
			SET required_hosts_json = (
				SELECT json_group_array(host)
				FROM (
					SELECT value AS host
					FROM json_each(user_integrations.required_hosts_json)
					UNION
					SELECT value AS host
					FROM json_each(?)
					ORDER BY host
				)
			)
			WHERE user_id = ? AND name = ? AND platform_app_slug IS NOT NULL${andLiveDeletedAtSql()}`,
			)
			.bind(JSON.stringify(input.hosts), input.userId, input.name)
			.run(),
	)
})

/** Grant cleanup, then the row delete last (its `changes` tells if it existed). */
export function integrationConnectionDeleteStatements(input: {
	db: D1Database
	userId: string
	name: string
}): Array<D1PreparedStatement> {
	const liveRowSql = `FROM user_integrations
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}`
	return [
		...credentialGrantCleanupStatements(input.db, {
			ownerId: input.userId,
			credentialIdSql: `SELECT id ${liveRowSql}`,
			credentialIdBindings: [input.userId, input.name],
		}),
		input.db.prepare(`DELETE ${liveRowSql}`).bind(input.userId, input.name),
	]
}

export const deleteIntegrationConnection = Effect.fn(
	'integrations.repo.deleteIntegrationConnection',
)(function* (input: { db: D1Database; userId: string; name: string }) {
	const results = yield* d1(
		'integrations.repo.deleteIntegrationConnection',
		() => input.db.batch(integrationConnectionDeleteStatements(input)),
	)
	return (results.at(-1)?.meta.changes ?? 0) > 0
})

type PendingIntegrationCredentialIdRequest = {
	userId: string
	name: string
	deferred: ReturnType<typeof promiseWithResolvers<string | null>>
}

function promiseWithResolvers<A>() {
	return (
		Promise as PromiseConstructor & {
			withResolvers<T>(): {
				promise: Promise<T>
				resolve: (value: T) => void
				reject: (reason: unknown) => void
			}
		}
	).withResolvers<A>()
}

/**
 * Concurrent `getIntegrationCredentialId` calls against the same `APP_DB` in
 * one isolate turn share one batched `IN (…)` read per owner (KODY-AT). A lone
 * lookup still uses the single-name query.
 */
const pendingIntegrationCredentialIdBatches = new WeakMap<
	D1Database,
	Array<PendingIntegrationCredentialIdRequest>
>()

const nextMicrotask = Effect.callback<void>((resume) => {
	queueMicrotask(() => {
		resume(Effect.void)
	})
})

export const getIntegrationCredentialId = Effect.fn(
	'integrations.repo.getIntegrationCredentialId',
)(function* (input: { db: D1Database; userId: string; name: string }) {
	const db = input.db
	const deferred = promiseWithResolvers<string | null>()
	const wait = outbound(
		'integrations.repo.waitForCredentialIdBatch',
		() => deferred.promise,
		{ timeout: Infinity },
	)
	const pending = pendingIntegrationCredentialIdBatches.get(db)
	if (pending) {
		pending.push({
			userId: input.userId,
			name: input.name,
			deferred,
		})
		return yield* wait
	}
	pendingIntegrationCredentialIdBatches.set(db, [
		{
			userId: input.userId,
			name: input.name,
			deferred,
		},
	])
	yield* nextMicrotask
	yield* flushIntegrationCredentialIdBatch(db)
	return yield* wait
})

const loadIntegrationCredentialId = Effect.fn(
	'integrations.repo.loadIntegrationCredentialId',
)(function* (input: { db: D1Database; userId: string; name: string }) {
	const row = yield* d1('integrations.repo.loadIntegrationCredentialId', () =>
		input.db
			.prepare(
				`SELECT id FROM user_integrations
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(input.userId, input.name)
			.first<{ id: string }>(),
	)
	return row?.id ?? null
})

/**
 * Fresh D1 read of live integration credential ids for `names` under one
 * owner. Chunks to stay within D1's bound-parameter cap (one binding for
 * user id). Missing and soft-deleted names are omitted from the map.
 */
const loadIntegrationCredentialIdsByNames = Effect.fn(
	'integrations.repo.loadIntegrationCredentialIdsByNames',
)(function* (input: {
	db: D1Database
	userId: string
	names: ReadonlyArray<string>
}) {
	const byName = new Map<string, string>()
	if (input.names.length === 0) return byName
	const nameChunks = chunkArray([...input.names], maxD1BoundParameters - 1)
	for (const names of nameChunks) {
		const placeholders = names.map(() => '?').join(', ')
		const { results } = yield* d1(
			'integrations.repo.loadIntegrationCredentialIdsByNames',
			() =>
				input.db
					.prepare(
						`SELECT id, name FROM user_integrations
				WHERE user_id = ? AND name IN (${placeholders})${andLiveDeletedAtSql()}`,
					)
					.bind(input.userId, ...names)
					.all<{ id: string; name: string }>(),
		)
		for (const row of results ?? []) {
			byName.set(row.name, row.id)
		}
	}
	return byName
})

const flushIntegrationCredentialIdBatch = Effect.fn(
	'integrations.repo.flushIntegrationCredentialIdBatch',
)(function* (db: D1Database) {
	const pending = pendingIntegrationCredentialIdBatches.get(db)
	pendingIntegrationCredentialIdBatches.delete(db)
	if (!pending || pending.length === 0) return

	const byUserId = new Map<
		string,
		Array<PendingIntegrationCredentialIdRequest>
	>()
	for (const request of pending) {
		const group = byUserId.get(request.userId)
		if (group) group.push(request)
		else byUserId.set(request.userId, [request])
	}

	yield* Effect.forEach(
		[...byUserId.entries()],
		([userId, requests]) =>
			Effect.gen(function* () {
				const uniqueNames = [
					...new Set(requests.map((request) => request.name)),
				]
				const [singleName] = uniqueNames
				if (uniqueNames.length === 1 && singleName) {
					const credentialId = yield* loadIntegrationCredentialId({
						db,
						userId,
						name: singleName,
					})
					for (const request of requests) {
						request.deferred.resolve(credentialId)
					}
					return
				}
				const byName = yield* loadIntegrationCredentialIdsByNames({
					db,
					userId,
					names: uniqueNames,
				})
				for (const request of requests) {
					request.deferred.resolve(byName.get(request.name) ?? null)
				}
			}).pipe(
				Effect.catch((error) =>
					// Isolate failures per owner so one D1 error does not reject
					// unrelated lookups that share the same microtask flush.
					Effect.forEach(
						requests,
						(request) => Effect.sync(() => request.deferred.reject(error)),
						{ discard: true },
					),
				),
			),
		{ concurrency: 'unbounded', discard: true },
	)
})

export const getIntegrationCredentialCiphertexts = Effect.fn(
	'integrations.repo.getIntegrationCredentialCiphertexts',
)(function* (input: { db: D1Database; userId: string; name: string }) {
	const row = yield* d1(
		'integrations.repo.getIntegrationCredentialCiphertexts',
		() =>
			input.db
				.prepare(
					`SELECT id, access_token_encrypted, refresh_token_encrypted
			FROM user_integrations
			WHERE user_id = ? AND name = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(input.userId, input.name)
				.first<{
					id: string
					access_token_encrypted: string | null
					refresh_token_encrypted: string | null
				}>(),
	)
	if (!row) return null
	return {
		credentialId: row.id,
		accessTokenEncrypted: row.access_token_encrypted,
		refreshTokenEncrypted: row.refresh_token_encrypted,
	}
})

/**
 * The refresh token a lease holder may send. It reads only while the lease is
 * still held and the access token is the one the holder saw before claiming,
 * so a reconnect in between never has its tokens sent or replaced.
 */
export const getIntegrationRefreshTokenCiphertextForLease = Effect.fn(
	'integrations.repo.getIntegrationRefreshTokenCiphertextForLease',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	leaseId: string
	accessTokenEncrypted: string | null
}): Effect.fn.Return<
	| { held: true; refreshTokenEncrypted: string | null }
	| { held: false; savedAt: string | null },
	OutboundCallError
> {
	const row = yield* d1(
		'integrations.repo.getIntegrationRefreshTokenCiphertextForLease',
		() =>
			input.db
				.prepare(
					`SELECT refresh_token_encrypted
			FROM user_integrations
			WHERE user_id = ? AND name = ? AND token_refresh_lease_id = ?
				AND access_token_encrypted IS ?${andLiveDeletedAtSql()}
			LIMIT 1`,
				)
				.bind(
					input.userId,
					input.name,
					input.leaseId,
					input.accessTokenEncrypted,
				)
				.first<{ refresh_token_encrypted: string | null }>(),
	)
	if (row)
		return { held: true, refreshTokenEncrypted: row.refresh_token_encrypted }
	const current = yield* d1(
		'integrations.repo.getIntegrationRefreshTokenSavedAt',
		() =>
			input.db
				.prepare(
					`SELECT COALESCE(token_refreshed_at, updated_at) AS saved_at
			FROM user_integrations
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
				)
				.bind(input.userId, input.name)
				.first<{ saved_at: string | null }>(),
	)
	return { held: false, savedAt: current?.saved_at ?? null }
})

export const updateIntegrationCredentialCiphertexts = Effect.fn(
	'integrations.repo.updateIntegrationCredentialCiphertexts',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	accessTokenEncrypted: string
	refreshTokenEncrypted: string | null
	refreshPolicy: IntegrationRefreshPolicy
	/** When set, the write only lands while this refresh lease is still held. */
	refreshLeaseId?: string
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const leaseFence =
		input.refreshLeaseId === undefined ? '' : ' AND token_refresh_lease_id = ?'
	// A connect or manual token save replaces the grant, so it ends any
	// in-flight refresh: that refresher's lease-fenced write must not put the
	// old grant's tokens back over these.
	const leaseRelease =
		input.refreshLeaseId === undefined
			? `,
				token_refresh_lease_id = NULL,
				token_refresh_lease_expires_at = NULL`
			: ''
	// Stamp connected_at on first successful token write (user-lane OAuth
	// connect used to leave it null). COALESCE keeps the original connect
	// time across refreshes and reconnect token rotates.
	const result = yield* d1(
		'integrations.repo.updateIntegrationCredentialCiphertexts',
		() =>
			input.db
				.prepare(
					`UPDATE user_integrations
			SET access_token_encrypted = ?,
				refresh_token_encrypted = COALESCE(?, refresh_token_encrypted),
				refresh_policy = ?,
				connected_at = COALESCE(connected_at, ?),
				updated_at = ?${leaseRelease}
			WHERE user_id = ? AND name = ?${leaseFence}${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.accessTokenEncrypted,
					input.refreshTokenEncrypted,
					input.refreshPolicy,
					now,
					now,
					input.userId,
					input.name,
					...(input.refreshLeaseId === undefined ? [] : [input.refreshLeaseId]),
				)
				.run(),
	)
	return { written: result.meta.changes > 0 }
})

/** Live connection names and MCP server names share the by-name namespace. */
export const isIntegrationNameTaken = Effect.fn(
	'integrations.repo.isIntegrationNameTaken',
)(function* (input: { db: D1Database; userId: string; name: string }) {
	// Soft-deleted connection rows keep their primary key, so they block too.
	const row = yield* d1('integrations.repo.isIntegrationNameTaken', () =>
		input.db
			.prepare(
				`SELECT 1 AS taken FROM user_integrations WHERE user_id = ? AND name = ?
			UNION ALL
			SELECT 1 AS taken FROM mcp_server_settings
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
			)
			.bind(input.userId, input.name, input.userId, input.name)
			.first<{ taken: number }>(),
	)
	return row != null
})

/**
 * Renames a connection row in place with its tokens re-sealed under the new
 * name. The write lands only while the row still has the name and tokens the
 * caller read and no refresh lease is held, so a concurrent refresh or
 * reconnect is never overwritten.
 */
export const renameIntegrationConnectionRow = Effect.fn(
	'integrations.repo.renameIntegrationConnectionRow',
)(function* (input: {
	db: D1Database
	userId: string
	credentialId: string
	fromName: string
	toName: string
	before: {
		accessTokenEncrypted: string | null
		refreshTokenEncrypted: string | null
	}
	after: {
		accessTokenEncrypted: string | null
		refreshTokenEncrypted: string | null
	}
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'integrations.repo.renameIntegrationConnectionRow',
		() =>
			input.db
				.prepare(
					`UPDATE user_integrations
			SET name = ?, access_token_encrypted = ?, refresh_token_encrypted = ?,
				updated_at = ?
			WHERE user_id = ? AND id = ? AND name = ?
				AND access_token_encrypted IS ? AND refresh_token_encrypted IS ?
				AND (token_refresh_lease_id IS NULL
					OR token_refresh_lease_expires_at IS NULL
					OR token_refresh_lease_expires_at <= ?)${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.toName,
					input.after.accessTokenEncrypted,
					input.after.refreshTokenEncrypted,
					now,
					input.userId,
					input.credentialId,
					input.fromName,
					input.before.accessTokenEncrypted,
					input.before.refreshTokenEncrypted,
					now,
				)
				.run(),
	)
	return { written: result.meta.changes > 0 }
})

export const getOauthAppClientSecretCiphertext = Effect.fn(
	'integrations.repo.getOauthAppClientSecretCiphertext',
)(function* (input: { db: D1Database; userId: string; slug: string }) {
	const row = yield* d1(
		'integrations.repo.getOauthAppClientSecretCiphertext',
		() =>
			input.db
				.prepare(
					`SELECT client_secret_encrypted
			FROM user_oauth_apps
			WHERE user_id = ? AND slug = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(input.userId, input.slug)
				.first<{ client_secret_encrypted: string | null }>(),
	)
	return row?.client_secret_encrypted ?? null
})

export const updateOauthAppClientSecretCiphertext = Effect.fn(
	'integrations.repo.updateOauthAppClientSecretCiphertext',
)(function* (input: {
	db: D1Database
	userId: string
	slug: string
	clientSecretEncrypted: string
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('integrations.repo.updateOauthAppClientSecretCiphertext', () =>
		input.db
			.prepare(
				`UPDATE user_oauth_apps
			SET client_secret_encrypted = ?, updated_at = ?
			WHERE user_id = ? AND slug = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.clientSecretEncrypted, now, input.userId, input.slug)
			.run(),
	)
})

export const updateIntegrationUsage = Effect.fn(
	'integrations.repo.updateIntegrationUsage',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	usageMode: IntegrationUsageMode
	allowedPackageIds: Array<string>
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1('integrations.repo.updateIntegrationUsage', () =>
		input.db
			.prepare(
				`UPDATE user_integrations
			SET usage_mode = ?,
				allowed_packages_json = ?,
				updated_at = ?
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				input.usageMode,
				stringifyAllowedPackages(input.allowedPackageIds),
				now,
				input.userId,
				input.name,
			)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export function mapOauthAppRow(row: UserOauthAppRow): UserOauthApp {
	return {
		userId: row.user_id,
		slug: row.slug,
		provider: row.provider,
		label: row.label,
		clientId: row.client_id,
		hasClientSecret: row.has_client_secret === 1,
		tokenUrl: row.token_url,
		authorizeUrl: row.authorize_url,
		deviceAuthorizationUrl: row.device_authorization_url ?? null,
		apiBaseUrl: row.api_base_url,
		flow: row.flow,
		usePkce: row.use_pkce == null ? null : row.use_pkce === 1,
		tokenExchangeStyle: row.token_exchange_style,
		scopeSeparator: row.scope_separator,
		extraAuthorizeParams: parseJsonObject(row.extra_authorize_params_json),
		logoKey: row.logo_key ?? null,
		logoContentType: row.logo_content_type ?? null,
		logoSource: row.logo_source ?? null,
		faviconSourceHost: row.favicon_source_host ?? null,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function mapGrantedScopes(row: UserIntegrationRow): GrantedScopes | null {
	const source = row.granted_scopes_source
	if (
		row.granted_scopes_json == null ||
		!row.granted_scopes_checked_at ||
		!grantedScopesSourceValues.some((value) => value === source)
	) {
		return null
	}
	return {
		scopes: parseJsonStringArray(row.granted_scopes_json),
		source: source as GrantedScopes['source'],
		checkedAt: row.granted_scopes_checked_at,
	}
}

/** Records what the provider granted on the token just stored for one connection. */
export const recordIntegrationGrantedScopes = Effect.fn(
	'integrations.repo.recordIntegrationGrantedScopes',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	granted: GrantedScopes | null
}) {
	yield* d1('integrations.repo.recordIntegrationGrantedScopes', () =>
		input.db
			.prepare(
				`UPDATE user_integrations
			SET granted_scopes_json = ?,
				granted_scopes_source = ?,
				granted_scopes_checked_at = ?
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				input.granted ? JSON.stringify(input.granted.scopes) : null,
				input.granted?.source ?? null,
				input.granted?.checkedAt ?? null,
				input.userId,
				input.name,
			)
			.run(),
	)
})

/**
 * Changes the scopes one platform connection requests on its next connect.
 * Touches only that connection row: the platform app's default and allowed
 * scopes and every sibling connection keep their own lists.
 */
export const updatePlatformIntegrationRequestedScopes = Effect.fn(
	'integrations.repo.updatePlatformIntegrationRequestedScopes',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	scopes: Array<string>
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'integrations.repo.updatePlatformIntegrationRequestedScopes',
		() =>
			input.db
				.prepare(
					`UPDATE user_integrations
			SET scopes_json = ?, updated_at = ?
			WHERE user_id = ? AND name = ? AND platform_app_slug IS NOT NULL${andLiveDeletedAtSql()}`,
				)
				.bind(JSON.stringify(input.scopes), now, input.userId, input.name)
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export function mapIntegrationRow(
	row: UserIntegrationRow,
): UserIntegrationConnection {
	const refreshPolicy = isIntegrationRefreshPolicy(row.refresh_policy)
		? row.refresh_policy
		: null
	return {
		credentialId: row.id,
		userId: row.user_id,
		name: row.name,
		appSlug: row.app_slug,
		platformAppSlug: row.platform_app_slug,
		accountLabel: row.account_label,
		description: row.description,
		scopes: parseJsonStringArray(row.scopes_json),
		requiredHosts: parseJsonStringArray(row.required_hosts_json),
		usageMode: normalizeIntegrationUsageMode(row.usage_mode),
		allowedPackageIds: parseAllowedPackages(row.allowed_packages_json),
		connectedAt: row.connected_at,
		tokenRefreshedAt: row.token_refreshed_at,
		lastAuthFailure: mapLastAuthFailure(row, refreshPolicy),
		refreshPolicy,
		grantedScopes: mapGrantedScopes(row),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

export const writeIntegrationAuthFailure = Effect.fn(
	'integrations.repo.writeIntegrationAuthFailure',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	reason: IntegrationAuthFailureReason
	providerError?: string | null
	providerErrorDescription?: string | null
	httpStatus?: number | null
	reconnectable: boolean
	/**
	 * Snapshot from the refresh that is failing. `IS` is NULL-safe so a
	 * concurrent winner that already advanced `token_refreshed_at` (and
	 * cleared health) is not overwritten by a loser `invalid_grant`.
	 */
	expectedTokenRefreshedAt: string | null
	occurredAt?: string
}) {
	const now =
		input.occurredAt ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('integrations.repo.writeIntegrationAuthFailure', () =>
		input.db
			.prepare(
				`UPDATE user_integrations
			SET auth_failed_at = ?,
				auth_failed_reason = ?,
				auth_failed_provider_error = ?,
				auth_failed_provider_description = ?,
				auth_failed_http_status = ?,
				auth_failed_reconnectable = ?,
				updated_at = ?
			WHERE user_id = ? AND name = ? AND token_refreshed_at IS ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				now,
				input.reason,
				input.providerError ?? null,
				input.providerErrorDescription ?? null,
				input.httpStatus ?? null,
				input.reconnectable ? 1 : 0,
				now,
				input.userId,
				input.name,
				input.expectedTokenRefreshedAt,
			)
			.run(),
	)
})

export const clearIntegrationAuthFailure = Effect.fn(
	'integrations.repo.clearIntegrationAuthFailure',
)(function* (input: { db: D1Database; userId: string; name: string }) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('integrations.repo.clearIntegrationAuthFailure', () =>
		input.db
			.prepare(
				`UPDATE user_integrations
			SET auth_failed_at = NULL,
				auth_failed_reason = NULL,
				auth_failed_provider_error = NULL,
				auth_failed_provider_description = NULL,
				auth_failed_http_status = NULL,
				auth_failed_reconnectable = NULL,
				updated_at = ?
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}`,
			)
			.bind(now, input.userId, input.name)
			.run(),
	)
})

export type IntegrationTokenRefreshLeaseClaim =
	| { status: 'claimed' }
	| { status: 'held' }
	| { status: 'refreshed'; tokenRefreshedAt: string }
	| { status: 'stale' }
	| { status: 'missing' }

/**
 * Claims the per-connection refresh lease only while `token_refreshed_at` still
 * matches what the caller observed and no unexpired lease is held. When the
 * claim fails, the re-read tells the caller whether another writer already
 * refreshed (use the stored token), the connection was replaced since the
 * caller read it (`stale`: re-read and start over), or a lease is still held
 * (wait).
 */
export const claimIntegrationTokenRefreshLease = Effect.fn(
	'integrations.repo.claimIntegrationTokenRefreshLease',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	leaseId: string
	expectedTokenRefreshedAt: string | null
	now: Date
	leaseMs: number
}): Effect.fn.Return<IntegrationTokenRefreshLeaseClaim, OutboundCallError> {
	const nowIso = input.now.toISOString()
	const expiresAt = new Date(input.now.getTime() + input.leaseMs).toISOString()
	const claim = yield* d1(
		'integrations.repo.claimIntegrationTokenRefreshLease',
		() =>
			input.db
				.prepare(
					`UPDATE user_integrations
			SET token_refresh_lease_id = ?,
				token_refresh_lease_expires_at = ?
			WHERE user_id = ? AND name = ?
				AND token_refreshed_at IS ?
				AND (
					token_refresh_lease_expires_at IS NULL
					OR token_refresh_lease_expires_at <= ?
				)${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.leaseId,
					expiresAt,
					input.userId,
					input.name,
					input.expectedTokenRefreshedAt,
					nowIso,
				)
				.run(),
	)
	if (claim.meta.changes === 1) return { status: 'claimed' }
	const row = yield* d1(
		'integrations.repo.readIntegrationTokenRefreshedAt',
		() =>
			input.db
				.prepare(
					`SELECT token_refreshed_at
			FROM user_integrations
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
				)
				.bind(input.userId, input.name)
				.first<{ token_refreshed_at: string | null }>(),
	)
	if (!row) return { status: 'missing' }
	if (row.token_refreshed_at === input.expectedTokenRefreshedAt) {
		return { status: 'held' }
	}
	if (row.token_refreshed_at === null) return { status: 'stale' }
	return { status: 'refreshed', tokenRefreshedAt: row.token_refreshed_at }
})

export const releaseIntegrationTokenRefreshLease = Effect.fn(
	'integrations.repo.releaseIntegrationTokenRefreshLease',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	leaseId: string
}) {
	yield* d1('integrations.repo.releaseIntegrationTokenRefreshLease', () =>
		input.db
			.prepare(
				`UPDATE user_integrations
			SET token_refresh_lease_id = NULL,
				token_refresh_lease_expires_at = NULL
			WHERE user_id = ? AND name = ? AND token_refresh_lease_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.name, input.leaseId)
			.run(),
	)
})

function mapLastAuthFailure(
	row: {
		auth_failed_at?: string | null
		auth_failed_reason?: string | null
		auth_failed_provider_error?: string | null
		auth_failed_provider_description?: string | null
		auth_failed_http_status?: number | null
		auth_failed_reconnectable?: number | null
	},
	refreshPolicy: IntegrationRefreshPolicy | null,
) {
	const occurredAt = row.auth_failed_at?.trim() ?? ''
	const reason = row.auth_failed_reason?.trim() ?? ''
	if (!occurredAt || !isIntegrationAuthFailureReason(reason)) return null
	// A non-expiring grant is healthy without a refresh token, so a stale
	// snapshot from before the policy was known must not surface as trouble.
	if (
		reason === 'missing_refresh_token' &&
		refreshPolicy === 'not_applicable'
	) {
		return null
	}
	return {
		occurredAt,
		reason,
		providerError: row.auth_failed_provider_error ?? null,
		providerErrorDescription: row.auth_failed_provider_description ?? null,
		httpStatus:
			row.auth_failed_http_status == null
				? null
				: Number(row.auth_failed_http_status),
		reconnectable: row.auth_failed_reconnectable === 1,
	}
}

/**
 * True when the connection row cannot join a live OAuth (user or platform) app.
 * List callers skip these; single-get still throws in {@link mapJoinedRow}.
 */
function isOrphanJoinedRow(row: JoinedIntegrationRow): boolean {
	if (row.platform_app_slug != null) {
		return row.p_slug == null
	}
	return row.app_slug == null || row.a_slug == null
}

function mapJoinedRow(row: JoinedIntegrationRow): JoinedIntegration {
	const connection = mapIntegrationRow({
		id: row.connection_id,
		user_id: row.user_id,
		name: row.connection_name,
		app_slug: row.app_slug,
		platform_app_slug: row.platform_app_slug,
		account_label: row.account_label,
		description: row.description,
		scopes_json: row.scopes_json,
		required_hosts_json: row.required_hosts_json,
		usage_mode: normalizeIntegrationUsageMode(row.usage_mode),
		allowed_packages_json: row.allowed_packages_json ?? '[]',
		connected_at: row.connected_at,
		token_refreshed_at: row.token_refreshed_at,
		auth_failed_at: row.auth_failed_at,
		auth_failed_reason: row.auth_failed_reason,
		auth_failed_provider_error: row.auth_failed_provider_error,
		auth_failed_provider_description: row.auth_failed_provider_description,
		auth_failed_http_status: row.auth_failed_http_status,
		auth_failed_reconnectable: row.auth_failed_reconnectable,
		refresh_policy: row.refresh_policy,
		granted_scopes_json: row.granted_scopes_json,
		granted_scopes_source: row.granted_scopes_source,
		granted_scopes_checked_at: row.granted_scopes_checked_at,
		created_at: row.connection_created_at,
		updated_at: row.connection_updated_at,
	})
	if (row.platform_app_slug != null && row.p_slug != null) {
		return {
			lane: 'platform',
			app: mapPlatformOauthAppRow({
				slug: row.p_slug,
				provider: row.p_provider ?? row.p_slug,
				label: row.p_label,
				description: row.p_description ?? null,
				client_id: row.p_client_id ?? '',
				client_secret_encrypted: row.p_client_secret_encrypted,
				token_url: row.p_token_url ?? '',
				authorize_url: row.p_authorize_url ?? '',
				device_authorization_url: row.p_device_authorization_url ?? null,
				api_base_url: row.p_api_base_url,
				flow: row.p_flow ?? 'pkce',
				use_pkce: row.p_use_pkce,
				token_exchange_style: row.p_token_exchange_style,
				scope_separator: row.p_scope_separator,
				extra_authorize_params_json: row.p_extra_authorize_params_json ?? '{}',
				allowed_scopes_json: row.p_allowed_scopes_json ?? '[]',
				default_scopes_json: row.p_default_scopes_json ?? '[]',
				required_hosts_json: row.p_required_hosts_json ?? '[]',
				enabled: row.p_enabled ?? 0,
				visibility: row.p_visibility ?? 'draft',
				logo_key: row.p_logo_key ?? null,
				logo_content_type: row.p_logo_content_type ?? null,
				created_at: row.p_created_at ?? '',
				updated_at: row.p_updated_at ?? '',
			}),
			connection,
		}
	}
	if (row.app_slug == null || row.a_slug == null) {
		throw new Error(
			`Integration "${row.connection_name}" references a missing OAuth app.`,
		)
	}
	return {
		lane: 'user',
		app: mapOauthAppRow({
			user_id: row.a_user_id ?? row.app_owner_id ?? row.user_id,
			slug: row.a_slug,
			provider: row.a_provider ?? row.a_slug,
			label: row.a_label,
			client_id: row.a_client_id ?? '',
			has_client_secret: row.a_has_client_secret,
			token_url: row.a_token_url ?? '',
			authorize_url: row.a_authorize_url,
			device_authorization_url: row.a_device_authorization_url ?? null,
			api_base_url: row.a_api_base_url,
			flow: row.a_flow ?? 'pkce',
			use_pkce: row.a_use_pkce,
			token_exchange_style: row.a_token_exchange_style,
			scope_separator: row.a_scope_separator,
			extra_authorize_params_json: row.a_extra_authorize_params_json ?? '{}',
			logo_key: row.a_logo_key ?? null,
			logo_content_type: row.a_logo_content_type ?? null,
			logo_source: row.a_logo_source ?? null,
			favicon_source_host: row.a_favicon_source_host ?? null,
			created_at: row.a_created_at ?? '',
			updated_at: row.a_updated_at ?? '',
		}),
		connection,
	}
}

function parseJsonObject(raw: string): Record<string, string> {
	const parsed = parseJsonWithFallback<unknown>(raw, null)
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return {}
	}
	const result: Record<string, string> = {}
	for (const [key, value] of Object.entries(parsed)) {
		if (typeof value === 'string') result[key] = value
	}
	return result
}
