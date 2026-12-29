import {
	connectionSignInGuard,
	planExactReplacement,
	type ConnectionSignIn,
	IntegrationConnectConflictError,
} from './connection-sign-in.ts'
import { browserCompletionStatement } from './browser-completion.ts'
import { deviceCompletionStatement } from './device-completion.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { credentialAuditEvent } from '#worker/credentials/credential-audit.ts'
import { planNewResourceCreatorAccess } from '#worker/orgs/creator-access.ts'
import {
	integrationAuditChange,
	oauthAppAuditShape,
} from './connection-audit.ts'
import { integrationAppOwnerSql } from './connected.ts'
import {
	readRowsSettled,
	temporaryGrantDueSql,
	type TemporaryGrantStatements,
} from '#worker/credentials/temporary-grants.ts'
import { resolveTokenExchangeStyle } from './oauth-token-exchange.ts'
import { apiRouteBaseUrl } from './platform-api-route.ts'
import {
	parsePlatformTokenOptions,
	readGrantList,
} from './platform-token-options.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import { parseJsonStringArray } from '@kody-internal/shared/json-parsing.ts'
import {
	isIntegrationAuthFailureReason,
	type IntegrationAuthFailureReason,
} from '#universal/connection-trouble.ts'
import {
	parseAllowedPackages,
	stringifyAllowedPackages,
} from '#worker/secrets/allowed-packages.ts'
import {
	normalizeIntegrationUsageMode,
	type IntegrationUsageMode,
} from './usage-mode.ts'
import {
	devicePolicyMatchSql,
	mapPlatformOauthAppRow,
	type PlatformDeviceRegistration,
	type PlatformOauthAppRow,
} from './platform-apps.ts'
import {
	parseAuthFailureDetectionJson,
	serializeAuthFailureDetectionRule,
} from './auth-failure-detection.ts'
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
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { deferWork } from '#worker/deferred-work.ts'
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
		oauth_grant_version: number
		connection_name: string
		app_slug: string | null
		platform_app_slug: string | null
		app_owner_id: string | null
		account_label: string | null
		description: string
		scopes_json: string
		required_hosts_json: string
		temporary_grant_due?: number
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
	auth_failure_detection_json,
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
	a.auth_failure_detection_json AS a_auth_failure_detection_json,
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
	p.token_options_json AS p_token_options_json,
	p.scope_separator AS p_scope_separator,
	p.extra_authorize_params_json AS p_extra_authorize_params_json,
	p.allowed_scopes_json AS p_allowed_scopes_json,
	p.default_scopes_json AS p_default_scopes_json,
	p.required_hosts_json AS p_required_hosts_json,
	p.auth_failure_detection_json AS p_auth_failure_detection_json,
	p.enabled AS p_enabled,
	p.visibility AS p_visibility,
	p.logo_key AS p_logo_key,
	p.logo_content_type AS p_logo_content_type,
	p.created_at AS p_created_at,
	p.updated_at AS p_updated_at,
	i.id AS connection_id,
	i.oauth_grant_version,
	i.name AS connection_name,
	i.app_slug AS app_slug,
	i.platform_app_slug AS platform_app_slug,
	i.app_owner_id AS app_owner_id,
	i.account_label AS account_label,
	i.description AS description,
	i.scopes_json AS scopes_json,
	i.required_hosts_json AS required_hosts_json,
	${temporaryGrantDueSql('i.id')} AS temporary_grant_due,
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

/**
 * Runs a connection read, and when a returned row holds an expired temporary
 * grant, settles it and reads again, so an expired host, package, or
 * placement part is gone before a caller sees the row.
 */
function readSettledConnections<Row extends object>(
	db: D1Database,
	read: () => Promise<Array<Row>>,
) {
	return readRowsSettled(db, read, (row) => {
		const fields = row as {
			temporary_grant_due?: number
			connection_id?: string
		}
		return Number(fields.temporary_grant_due ?? 0) === 1
			? (fields.connection_id ?? null)
			: null
	})
}

export async function listJoinedIntegrationsForUser(input: {
	db: D1Database
	userId: string
	excludeMemberConnections?: boolean
}): Promise<Array<JoinedIntegration>> {
	const results = await readSettledConnections(input.db, async () => {
		const result = await input.db
			.prepare(
				`SELECT ${joinedSelectColumns}
				${joinedFromClause}
				WHERE i.user_id = ?${andLiveDeletedAtSql('i')}
				${input.excludeMemberConnections ? 'AND i.member_connection = 0' : ''}
				ORDER BY i.name ASC`,
			)
			.bind(input.userId)
			.all<JoinedIntegrationRow>()
		return result.results ?? []
	})
	// Skip orphan OAuth/platform joins so one soft-deleted app cannot fail
	// the whole list (search, account UI, waiting probe). Single-get still
	// throws via mapJoinedRow so callers learn the connection is broken.
	const joined: Array<JoinedIntegration> = []
	for (const row of results) {
		if (isOrphanJoinedRow(row)) continue
		joined.push(mapJoinedRow(row))
	}
	return joined
}

/** Uses a named shared connection for this app, or the sole match. */
export async function loadSharedOAuthScopeDefaults(input: {
	db: D1Database
	orgId: string
	appSlug: string
	connectionName: string
}) {
	const { results } = await input.db
		.prepare(
			`SELECT name, scopes_json FROM user_integrations
		WHERE user_id = ? AND COALESCE(app_owner_id, user_id) = user_id
			AND app_slug = ? AND deleted_at IS NULL AND member_connection = 0
		ORDER BY (name = ?) DESC, (name = ?) DESC, name
		LIMIT 2`,
		)
		.bind(input.orgId, input.appSlug, input.connectionName, input.appSlug)
		.all<{ name: string; scopes_json: string }>()
	const [first] = results
	if (
		!first ||
		(results.length > 1 &&
			first.name !== input.connectionName &&
			first.name !== input.appSlug)
	)
		return []
	return parseJsonStringArray(first.scopes_json)
}

export async function getJoinedIntegrationByName(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<JoinedIntegration | null> {
	const [row] = await readSettledConnections(input.db, async () => {
		const found = await input.db
			.prepare(
				`SELECT ${joinedSelectColumns}
				${joinedFromClause}
				WHERE i.user_id = ? AND i.name = ?${andLiveDeletedAtSql('i')}
				LIMIT 1`,
			)
			.bind(input.userId, input.name)
			.first<JoinedIntegrationRow>()
		return found ? [found] : []
	})
	return row ? mapJoinedRow(row) : null
}

export async function listOrgIntegrationApiBaseUrls(input: {
	db: D1Database
	orgId: string
}) {
	const { results } = await input.db
		.prepare(
			`SELECT i.name, i.required_hosts_json, p.token_options_json,
				CASE WHEN i.platform_app_slug IS NOT NULL THEN p.api_base_url
			                     ELSE a.api_base_url END AS api_base_url
			 ${joinedFromClause}
			 WHERE i.user_id = ?${andLiveDeletedAtSql('i')}
			 AND (i.platform_app_slug IS NOT NULL OR ${integrationAppOwnerSql('i')} = i.user_id)
			 ORDER BY i.name`,
		)
		.bind(input.orgId)
		.all<{
			name: string
			api_base_url: string | null
			required_hosts_json: string
			token_options_json: string | null
		}>()
	return Object.fromEntries(
		results.flatMap((row) => {
			const route = parsePlatformTokenOptions(row.token_options_json)?.apiRoute
			const base = route
				? apiRouteBaseUrl(route, readGrantList(row.required_hosts_json))
				: row.api_base_url
			return base ? [[row.name, base] as const] : []
		}),
	)
}

export async function getOauthAppBySlug(input: {
	db: D1Database
	userId: string
	slug: string
}): Promise<UserOauthApp | null> {
	const row = await input.db
		.prepare(
			`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ? AND slug = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(input.userId, input.slug)
		.first<UserOauthAppRow>()
	return row ? mapOauthAppRow(row) : null
}

export async function listOauthAppsByProvider(input: {
	db: D1Database
	userId: string
	provider: string
}): Promise<Array<UserOauthApp>> {
	const result = await input.db
		.prepare(
			`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ? AND provider = ?${andLiveDeletedAtSql()}
			ORDER BY slug ASC`,
		)
		.bind(input.userId, input.provider)
		.all<UserOauthAppRow>()
	return (result.results ?? []).map(mapOauthAppRow)
}

export async function findOauthAppByClientCredentials(input: {
	db: D1Database
	userId: string
	clientId: string
}): Promise<UserOauthApp | null> {
	const row = await input.db
		.prepare(
			`SELECT ${appSelectColumns}
			FROM user_oauth_apps
			WHERE user_id = ?
				AND client_id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(input.userId, input.clientId)
		.first<UserOauthAppRow>()
	return row ? mapOauthAppRow(row) : null
}

/** Match an app only when the full app-level tuple agrees (not just credentials). */
export async function findOauthAppByAppTuple(input: {
	db: D1Database
	userId: string
	preferredSlug?: string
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
	authFailureDetectionJson?: string | null
}): Promise<UserOauthApp | null> {
	const matchAuthFailure = input.authFailureDetectionJson !== undefined
	const authFailureClause = matchAuthFailure
		? '\n\t\t\t\tAND auth_failure_detection_json IS ?'
		: ''
	const bindings = [
		input.userId,
		input.clientId,
		input.tokenUrl,
		input.authorizeUrl,
		input.deviceAuthorizationUrl,
		input.apiBaseUrl,
		input.flow,
		input.usePkce,
		resolveTokenExchangeStyle({ tokenUrl: input.tokenUrl }),
		resolveTokenExchangeStyle(input),
		input.scopeSeparator,
		input.extraAuthorizeParamsJson,
		...(matchAuthFailure ? [input.authFailureDetectionJson] : []),
		input.preferredSlug ?? null,
	]
	const row = await input.db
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
				AND COALESCE(token_exchange_style, ?) = ?
				AND scope_separator IS ?
				AND extra_authorize_params_json = ?${authFailureClause}${andLiveDeletedAtSql()}
			ORDER BY slug IS ? DESC
			LIMIT 1`,
		)
		.bind(...bindings)
		.first<UserOauthAppRow>()
	return row ? mapOauthAppRow(row) : null
}

export async function listOauthAppsWithConnectionCounts(input: {
	db: D1Database
	userId: string
}): Promise<Array<UserOauthAppWithConnectionCount>> {
	const result = await input.db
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
				a.auth_failure_detection_json,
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
		.all<UserOauthAppWithCountRow>()
	return (result.results ?? []).map((row) => ({
		...mapOauthAppRow(row),
		connectionCount: Number(row.connection_count),
	}))
}

/** The name of a member's live connection pinned to an org app, if any. */
export async function getPinnedConnectionName(input: {
	db: D1Database
	personalOrgId: string
	personId: string
	appOwnerId: string
	appSlug: string
}): Promise<{ name: string; user_id: string } | null> {
	const row = await input.db
		.prepare(
			`SELECT name, user_id FROM user_integrations
			WHERE app_owner_id = ? AND app_slug = ?${andLiveDeletedAtSql()}
				AND ((member_connection = 1 AND user_id = app_owner_id AND connected_by_user_id = ?)
					OR (user_id = ? AND user_id <> app_owner_id))
			ORDER BY member_connection DESC LIMIT 1`,
		)
		.bind(input.appOwnerId, input.appSlug, input.personId, input.personalOrgId)
		.first<{ name: string; user_id: string }>()
	return row ?? null
}

export async function countConnectionsForApp(input: {
	db: D1Database
	userId: string
	appSlug: string
}): Promise<number> {
	const row = await input.db
		.prepare(
			`SELECT count(*) AS count
			FROM user_integrations
			WHERE app_owner_id = ? AND app_slug = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, input.appSlug)
		.first<{ count: number }>()
	return Number(row?.count ?? 0)
}

export const oauthClientSecretReentryMessage =
	'Re-enter the client secret to change the OAuth app client ID, endpoints, or token exchange style. Nothing was changed.'

/** Requires secret re-entry when the stored secret's client or endpoints change. */
type OauthAppWrite = {
	clientSecretEncrypted?: string
	row: Omit<
		UserOauthAppRow,
		| 'created_at'
		| 'updated_at'
		| 'logo_key'
		| 'logo_content_type'
		| 'logo_source'
		| 'favicon_source_host'
		| 'auth_failure_detection_json'
	> & {
		auth_failure_detection_json?: string | null
		created_at?: string
		updated_at?: string
	}
}

function oauthAppWriteStatement(
	input: OauthAppWrite & { db: D1Database },
	guard?: ReturnType<typeof connectionSignInGuard>,
) {
	const now = new Date().toISOString()
	const defaultExchangeStyle = resolveTokenExchangeStyle({
		tokenUrl: input.row.token_url,
	})
	return input.db
		.prepare(
			`INSERT INTO user_oauth_apps (
				user_id, slug, provider, label, client_id,
				token_url, authorize_url, device_authorization_url, api_base_url,
				flow, use_pkce, token_exchange_style, scope_separator,
				extra_authorize_params_json, auth_failure_detection_json,
				created_at, updated_at, client_secret_encrypted
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			WHERE ${guard?.sql ?? '1'}
			ON CONFLICT(user_id, slug)
			DO UPDATE SET
				client_secret_encrypted = COALESCE(excluded.client_secret_encrypted, user_oauth_apps.client_secret_encrypted),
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
				auth_failure_detection_json = excluded.auth_failure_detection_json,
				updated_at = excluded.updated_at
			WHERE excluded.client_secret_encrypted IS NOT NULL
				OR user_oauth_apps.client_secret_encrypted IS NULL
				OR (
					user_oauth_apps.client_id IS excluded.client_id
					AND user_oauth_apps.token_url IS excluded.token_url
					AND user_oauth_apps.authorize_url IS excluded.authorize_url
					AND user_oauth_apps.device_authorization_url IS excluded.device_authorization_url
					AND COALESCE(user_oauth_apps.token_exchange_style, ?) = COALESCE(excluded.token_exchange_style, ?)
				)`,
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
			input.row.auth_failure_detection_json ?? null,
			input.row.created_at ?? now,
			input.row.updated_at ?? now,
			input.clientSecretEncrypted ?? null,
			...(guard?.args ?? []),
			defaultExchangeStyle,
			defaultExchangeStyle,
		)
}

export async function upsertOauthApp(
	input: OauthAppWrite & { db: D1Database; clearRefreshTokenFor?: string },
): Promise<void> {
	const write = oauthAppWriteStatement(input)
	const result = input.clearRefreshTokenFor
		? (
				await input.db.batch([
					write,
					clearIntegrationRefreshTokenStatement({
						db: input.db,
						userId: input.row.user_id,
						name: input.clearRefreshTokenFor,
						afterAppWrite: true,
					}),
				])
			)[0]
		: await write.run()
	if (!result || result.meta.changes === 0) {
		throw new Error(oauthClientSecretReentryMessage)
	}
}

export async function updateOauthAppClientCredentials(input: {
	db: D1Database
	userId: string
	slug: string
	clientId: string
	/** Written with the new client id; otherwise a changed client id drops the old secret. */
	clientSecretEncrypted?: string
	updatedAt?: string
}): Promise<boolean> {
	const result = await input.db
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
			input.updatedAt ?? new Date().toISOString(),
			input.userId,
			input.slug,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function deleteOauthApp(input: {
	db: D1Database
	userId: string
	slug: string
}): Promise<boolean> {
	const result = await input.db
		.prepare(
			`DELETE FROM user_oauth_apps
			WHERE user_id = ? AND slug = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, input.slug)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Fill placement for an integration connection; null means anywhere. */
export async function getIntegrationFillPlacement(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<CredentialFillPlacement | null> {
	const [row] = await readSettledConnections(input.db, async () => {
		const found = await input.db
			.prepare(
				`SELECT placement_json, id AS connection_id,
					${temporaryGrantDueSql('user_integrations.id')} AS temporary_grant_due
				FROM user_integrations
				WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
				LIMIT 1`,
			)
			.bind(input.userId, input.name)
			.first<{ placement_json: string | null }>()
		return found ? [found] : []
	})
	return readCredentialFillPlacement(row?.placement_json)
}

/** Recheck the lookup used to choose the app on the first statement of the
 * sign-in transaction. A different account may have taken a free slug, joined
 * a previously private app, or changed a matched app since that lookup. */
export type SignInApp = {
	previous: UserOauthApp | null
	write?: OauthAppWrite
	requireUnshared?: boolean
}

function guardSignInApp(
	guard: ReturnType<typeof connectionSignInGuard>,
	signIn: ConnectionSignIn,
	slug: string,
	app: SignInApp,
) {
	const { userId } = signIn
	const { previous, write } = app
	if (
		(write && (write.row.user_id !== userId || write.row.slug !== slug)) ||
		(previous && (previous.userId !== userId || previous.slug !== slug)) ||
		(!previous && !write)
	)
		throw new IntegrationConnectConflictError()
	if (!previous)
		return {
			sql:
				guard.sql +
				' AND NOT EXISTS (SELECT 1 FROM user_oauth_apps WHERE user_id = ? AND slug = ?)',
			args: [...guard.args, userId, slug],
		}
	const exclusive = app.requireUnshared
	return {
		sql:
			guard.sql +
			` AND EXISTS (SELECT 1 FROM user_oauth_apps
			WHERE user_id = ? AND slug = ? AND deleted_at IS NULL
			AND created_at = ? AND updated_at = ? AND client_id = ?
			AND token_url = ? AND authorize_url IS ? AND device_authorization_url IS ?
			AND api_base_url IS ? AND token_exchange_style IS ?
			AND provider = ? AND label IS ? AND flow = ? AND use_pkce IS ?
			AND scope_separator IS ? AND extra_authorize_params_json = ?
			AND auth_failure_detection_json IS ?)` +
			(exclusive
				? ` AND NOT EXISTS (SELECT 1 FROM user_integrations
				WHERE app_owner_id = ? AND app_slug = ? AND deleted_at IS NULL
				AND id IS NOT ?)`
				: ''),
		args: [
			...guard.args,
			userId,
			slug,
			previous.createdAt,
			previous.updatedAt,
			previous.clientId,
			previous.tokenUrl,
			previous.authorizeUrl,
			previous.deviceAuthorizationUrl,
			previous.apiBaseUrl,
			previous.tokenExchangeStyle,
			previous.provider,
			previous.label,
			previous.flow,
			previous.usePkce == null ? null : Number(previous.usePkce),
			previous.scopeSeparator,
			JSON.stringify(previous.extraAuthorizeParams),
			serializeAuthFailureDetectionRule(previous.authFailureDetection),
			...(exclusive ? [userId, slug, signIn.target?.credentialId ?? null] : []),
		],
	}
}

/** An app write preserves its artwork and any secret that wasn't replaced. */
function signInChangesApp(app: SignInApp | undefined) {
	if (!app?.write) return false
	const { previous, write } = app
	if (!previous) return true
	const next = mapOauthAppRow({
		...write.row,
		has_client_secret: Number(
			Boolean(write.clientSecretEncrypted || previous.hasClientSecret),
		),
		auth_failure_detection_json: write.row.auth_failure_detection_json ?? null,
		created_at: previous.createdAt,
		updated_at: previous.updatedAt,
		logo_key: previous.logoKey ?? null,
		logo_content_type: previous.logoContentType ?? null,
		logo_source: previous.logoSource ?? null,
		favicon_source_host: previous.faviconSourceHost ?? null,
	})
	return oauthAppAuditShape(previous) !== oauthAppAuditShape(next)
}

// An ordinary settings save may finish after a new server-verified grant took the
// name. Verify the app again at the write, even outside the sign-in batch.
// A damaged policy cannot authorize a change of client.
const verifiedGrantSql = `CASE
 WHEN app.token_options_json IS NULL THEN 0
 WHEN json_valid(app.token_options_json) THEN (
   json_extract(app.token_options_json, '$.requireExactScopes') = 1
   OR json_type(app.token_options_json, '$.apiRoute') IS NOT NULL
 )
 ELSE 1 END`

export async function upsertIntegrationConnection(input: {
	db: D1Database
	row: Omit<UserIntegrationRow, 'id' | 'created_at' | 'updated_at'> & {
		created_at?: string
		updated_at?: string
	}
	memberCreatorId?: string
	/** Recheck the selected registration in the same transaction as the grant. */
	platformGuard?: {
		until: string | null
		updatedAt: string
		revision: string | null
		devicePolicy?: PlatformDeviceRegistration['policy']
		verifiedGrant?: boolean
	}
	signIn?: ConnectionSignIn
	/** Pinned member connections have a separate creation and access flow. */
	signInAudit?: OrgAuditWriter | null
	signInApp?: SignInApp
	resetRefreshToken?: boolean
}): Promise<void> {
	const now = new Date().toISOString()
	const { signIn, signInApp } = input
	const devicePolicy = input.platformGuard?.devicePolicy
	const pendingApp = signInApp?.write
	if (
		(signInApp && (!signIn || !input.row.app_slug)) ||
		(signIn &&
			(signIn.userId !== input.row.user_id ||
				signIn.name !== input.row.name ||
				Boolean(input.row.platform_app_slug) !== Boolean(input.platformGuard) ||
				Boolean(input.row.app_slug) !== Boolean(signInApp)))
	) {
		throw new IntegrationConnectConflictError()
	}
	let guard = signIn
		? connectionSignInGuard(signIn, input.memberCreatorId)
		: null
	if (signIn && guard && signInApp && input.row.app_slug) {
		guard = guardSignInApp(guard, signIn, input.row.app_slug, signInApp)
	}
	// Reserve the same UUID for the guarded insert and its creation audit.
	// Reconnects keep the existing ID. Other writes use the database default.
	const newId = signIn && !signIn.target ? crypto.randomUUID() : null
	const connection = input.db
		.prepare(
			`INSERT INTO user_integrations (
				user_id, name, app_slug, platform_app_slug, account_label, description,
				scopes_json, required_hosts_json, connected_at, token_refreshed_at,
				created_at, updated_at, provider, placement_json, app_owner_id,
				member_connection, connected_by_user_id, id
			)
			SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
				COALESCE(
					(SELECT provider FROM platform_oauth_apps WHERE slug = ?4),
					(SELECT provider FROM user_oauth_apps
						WHERE user_id = ?1 AND slug = ?3)
				),
				?13,
				CASE WHEN ?3 IS NULL THEN NULL ELSE ?1 END,
				?14 IS NOT NULL, ?14, ?15
			WHERE (?17 IS NULL OR EXISTS (
				SELECT 1 FROM platform_oauth_apps
				WHERE slug = ?4 AND enabled = 1
					AND ${devicePolicy ? devicePolicyMatchSql : 'updated_at = ?17 AND registration_revision IS ?18'}
					AND ((?16 IS NULL AND visibility = 'published') OR (
						visibility = 'draft' AND flow = 'confidential' AND preview_org_id = ?1
						AND preview_until = ?16
						AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = ?1${andActiveOrgSql('o')})
						AND preview_until > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
					))
			))
			AND ${pendingApp ? 'changes() > 0' : (guard?.sql ?? '1')}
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
				updated_at = excluded.updated_at
			WHERE user_integrations.member_connection = excluded.member_connection
				AND (user_integrations.platform_app_slug IS excluded.platform_app_slug OR NOT EXISTS (
					SELECT 1 FROM platform_oauth_apps AS app
					WHERE app.slug IN (user_integrations.platform_app_slug, excluded.platform_app_slug)
					AND ${verifiedGrantSql}
				))
				AND (?16 IS NULL OR (
					user_integrations.platform_app_slug = excluded.platform_app_slug
					AND user_integrations.app_slug IS NULL
					AND user_integrations.deleted_at IS NULL
				))
				AND (
					excluded.member_connection = 0 OR
					(user_integrations.connected_by_user_id = excluded.connected_by_user_id
						AND user_integrations.app_slug = excluded.app_slug
						AND user_integrations.deleted_at IS NULL)
				)`,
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
			input.memberCreatorId ?? null,
			newId,
			input.platformGuard?.until ?? null,
			input.platformGuard?.updatedAt ?? null,
			...(devicePolicy ?? [input.platformGuard?.revision ?? null]),
			...(pendingApp ? [] : (guard?.args ?? [])),
		)
	if (signIn && guard) {
		const { target, replacementAudit } = signIn
		const handoff =
			input.platformGuard?.verifiedGrant && target && replacementAudit
				? planExactReplacement(input.db, target, replacementAudit)
				: null
		// A skipped app or connection must never update an existing grant.
		// D1 executes the batch in a transaction and rolls it back on any error.
		const statements = [
			...(pendingApp
				? [oauthAppWriteStatement({ ...pendingApp, db: input.db }, guard)]
				: []),
			connection,
			...(handoff ? [handoff.statement] : []),
			integrationCredentialStatement({
				db: input.db,
				...signIn,
				resetRefreshToken: input.resetRefreshToken,
				afterConnectionWrite: true,
			}),
		]
		const grantIndex = statements.length - 1
		if (signIn.browserAttemptId) {
			if (
				!signIn.platformAccess ||
				!input.row.platform_app_slug ||
				signIn.deviceCompletionKey
			)
				throw new IntegrationConnectConflictError()
			statements.push(
				await browserCompletionStatement(
					input.db,
					{
						orgId: signIn.userId,
						actorId: signIn.platformAccess.actorId,
						name: signIn.name,
						platformAppSlug: input.row.platform_app_slug,
						attemptId: signIn.browserAttemptId,
					},
					handoff?.warning.outboxId,
				),
			)
		} else if (signIn.deviceCompletionKey) {
			statements.push(
				await deviceCompletionStatement(
					input.db,
					signIn.deviceCompletionKey,
					!!signIn.refreshTokenEncrypted,
					{
						...input.row,
						oauth_grant_version: (signIn.target?.grantVersion ?? 0) + 1,
					},
				),
			)
		}
		const credentialId = target?.credentialId ?? newId
		if (!credentialId || (replacementAudit && !target))
			throw new IntegrationConnectConflictError()
		const { row, signInAudit } = input
		// Compare the guarded snapshot with the actual write. A read by name
		// after commit can fail or already refer to a successor connection.
		const change =
			signInAudit &&
			integrationAuditChange({
				orgId: row.user_id,
				before: target && {
					description: target.description,
					accountLabel: target.accountLabel,
					scopes: parseJsonStringArray(target.scopesJson),
					requiredHosts: parseJsonStringArray(target.requiredHostsJson),
				},
				after: {
					credentialId,
					name: row.name,
					description: row.description,
					accountLabel: row.account_label,
					scopes: parseJsonStringArray(row.scopes_json),
					requiredHosts: parseJsonStringArray(row.required_hosts_json),
				},
				configChanged:
					target?.appSlug !== row.app_slug ||
					target?.platformAppSlug !== row.platform_app_slug ||
					signInChangesApp(signInApp),
			})
		const audits = replacementAudit && !handoff ? [replacementAudit] : []
		if (change && signInAudit)
			audits.push({ audit: signInAudit, event: credentialAuditEvent(change) })
		// Grant only on the original create. A reconnect cannot recover the
		// original actor from the retry, and may follow an intentional revocation.
		const creator =
			newId && change && signInAudit?.env && signInAudit.actorUserId
				? await planNewResourceCreatorAccess({
						db: input.db,
						orgId: row.user_id,
						resource: {
							resourceType: 'credential',
							resourceId: newId,
							family: 'integration',
						},
						creatorUserId: signInAudit.actorUserId,
						creatorProfileId: signInAudit.actorProfileId,
					})
				: null
		if (creator?.event && signInAudit)
			audits.push({ audit: signInAudit, event: creator.event })
		const plans = audits.map(({ audit, event }) => ({
			audit,
			plan: planOrgAuditOutbox(audit, event),
		}))
		for (const { plan } of plans)
			statements.push(
				orgAuditOutboxInsertStatement(input.db, plan, { onlyIfChanged: true }),
			)
		const guardedIndex = statements.length - 1
		if (creator) statements.push(...creator.statements)
		const results = await input.db
			.batch<{ id: string }>(statements)
			.catch((error: unknown) => {
				// As in invite acceptance, the guard aborts an otherwise unguarded
				// series of access writes by evaluating invalid JSON on a stale save.
				if (
					creator &&
					error instanceof Error &&
					/malformed JSON/i.test(error.message)
				)
					throw new IntegrationConnectConflictError()
				throw error
			})
		if (
			!results[guardedIndex]?.meta.changes ||
			results[grantIndex]?.results[0]?.id !== credentialId
		)
			throw new IntegrationConnectConflictError()
		const reviewPreviousGrant =
			handoff !== null &&
			results[grantIndex - 1]?.results[0]?.id === handoff.warning.outboxId
		signIn.onCommitted?.(credentialId, reviewPreviousGrant)
		if (handoff)
			await commitOrgAuditOutbox(
				{ ...handoff.audit, appDb: input.db },
				reviewPreviousGrant ? handoff.warning : handoff.clean,
			)
		for (const { audit, plan } of plans)
			await commitOrgAuditOutbox({ ...audit, appDb: input.db }, plan)
		return
	}
	const result = await connection.run()
	if (!result.meta.changes) {
		if (input.platformGuard?.until)
			throw new Error(
				'The preview or connection changed. Check the name and reopen the preview.',
			)
		throw new Error('That OAuth connection name is already in use.')
	}
}

export async function updateMemberIntegrationConnection(input: {
	db: D1Database
	orgId: string
	credentialId: string
	name: string
	creatorId: string
	appSlug: string
	accountLabel: string | null
	description: string
	scopes: Array<string>
	requiredHosts: Array<string>
	now: string
}) {
	const result = await input.db
		.prepare(
			`UPDATE user_integrations
		SET account_label = ?, description = ?, scopes_json = ?, required_hosts_json = ?, updated_at = ?
		WHERE id = ? AND user_id = ? AND name = ? AND app_slug = ? AND app_owner_id = user_id
			AND member_connection = 1 AND connected_by_user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL`,
		)
		.bind(
			input.accountLabel,
			input.description,
			JSON.stringify(input.scopes),
			JSON.stringify(input.requiredHosts),
			input.now,
			input.credentialId,
			input.orgId,
			input.name,
			input.appSlug,
			input.creatorId,
		)
		.run()
	if (!result.meta.changes)
		throw new Error('The member connection changed. Try again.')
}

export async function addPlatformIntegrationRequiredHosts(input: {
	db: D1Database
	userId: string
	name: string
	hosts: Array<string>
}): Promise<void> {
	await input.db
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
			WHERE user_id = ? AND name = ? AND platform_app_slug IS NOT NULL${andLiveDeletedAtSql()}
				AND NOT EXISTS (
					SELECT 1 FROM platform_oauth_apps AS app
					WHERE app.slug = user_integrations.platform_app_slug
					AND json_type(app.token_options_json, '$.apiRoute') IS NOT NULL
				)`,
		)
		.bind(JSON.stringify(input.hosts), input.userId, input.name)
		.run()
}

/** Grant cleanup, then the row delete last (its `changes` tells if it existed). */
export function integrationConnectionDeleteStatements(input: {
	db: D1Database
	userId: string
	name: string
	pinned?: { id: string; appOwnerId: string }
}): Array<D1PreparedStatement> {
	const liveRowSql = `FROM user_integrations
			WHERE user_id = ?${andLiveDeletedAtSql()}
			AND ${input.pinned ? 'id = ? AND app_owner_id = ?' : 'name = ?'}`
	const bindings = input.pinned
		? [input.userId, input.pinned.id, input.pinned.appOwnerId]
		: [input.userId, input.name]
	return [
		...credentialGrantCleanupStatements(input.db, {
			ownerId: input.userId,
			credentialIdSql: `SELECT id ${liveRowSql}`,
			credentialIdBindings: bindings,
		}),
		input.db.prepare(`DELETE ${liveRowSql}`).bind(...bindings),
	]
}

export async function deleteIntegrationConnection(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<boolean> {
	const results = await input.db.batch(
		integrationConnectionDeleteStatements(input),
	)
	return (results.at(-1)?.meta.changes ?? 0) > 0
}

/**
 * Only explicit disconnects that require upstream revocation need token
 * ciphertexts. Use the deleted row itself so a stale lookup cannot revoke
 * a replacement connection, or remove its grants. Moves do not call this.
 */
export async function deletePlatformConnectionForRevoke(input: {
	db: D1Database
	userId: string
	name: string
	credentialId: string
	platformAppSlug: string
	grantVersion: number
	verifiedGrant: boolean
}) {
	const grant = `FROM user_integrations
		WHERE user_id = ? AND name = ? AND id = ? AND platform_app_slug = ?
		AND app_slug IS NULL AND oauth_grant_version = ?${andLiveDeletedAtSql()}`
	const grantBindings = [
		input.userId,
		input.name,
		input.credentialId,
		input.platformAppSlug,
		input.grantVersion,
	]
	// Let a refresh already at the provider save its successor token first.
	// The batch checks the lease again so another refresh cannot race the
	// delete. A lost lease holder must not indefinitely block local removal.
	const deadline = Date.now() + 32_000
	let delayMs = 250
	for (;;) {
		const now = new Date()
		const force = now.getTime() >= deadline
		const row = force
			? grant
			: `${grant} AND (token_refresh_lease_id IS NULL
			OR token_refresh_lease_expires_at IS NULL OR token_refresh_lease_expires_at <= ?)`
		const bindings = force
			? grantBindings
			: [...grantBindings, now.toISOString()]
		const results = await input.db.batch<{
			access_token_encrypted: string | null
			refresh_token_encrypted: string | null
			revocation_uncertain: number
		}>([
			...credentialGrantCleanupStatements(input.db, {
				ownerId: input.userId,
				credentialIdSql: `SELECT id ${row}`,
				credentialIdBindings: bindings,
			}),
			input.db
				.prepare(
					`DELETE ${row} RETURNING access_token_encrypted, refresh_token_encrypted,
						token_refresh_lease_id IS NOT NULL OR
						(? AND (refresh_rotation_uncertain OR pending_source_id IS NOT NULL)) AS revocation_uncertain`,
				)
				.bind(...bindings, Number(input.verifiedGrant)),
		])
		const removed = results.at(-1)?.results[0]
		if (removed)
			return {
				accessTokenEncrypted: removed.access_token_encrypted,
				refreshTokenEncrypted: removed.refresh_token_encrypted,
				revocationUncertain: removed.revocation_uncertain === 1,
			}
		if (force) return null
		// Poll only the lease while it is held. Reconnects change the grant
		// version, so neither the wait nor cleanup can follow a replacement.
		for (;;) {
			const current = await input.db
				.prepare(`SELECT token_refresh_lease_expires_at AS expires ${grant}`)
				.bind(...grantBindings)
				.first<{ expires: string | null }>()
			if (!current) return null
			const remaining =
				Math.min(deadline, Date.parse(current.expires ?? '')) - Date.now()
			if (!(remaining > 0)) break
			await new Promise((resolve) =>
				setTimeout(resolve, Math.min(delayMs, remaining)),
			)
			delayMs = Math.min(delayMs * 2, 2000)
		}
	}
}

type PendingIntegrationCredentialIdRequest = {
	userId: string
	name: string
	resolve: (credentialId: PromiseLike<string | null>) => void
}

/**
 * Concurrent `getIntegrationCredentialId` calls against the same `APP_DB` in
 * one isolate turn share one batched `IN (…)` read per owner (KODY-AT). The
 * fetch gateway resolves N `{{integration-token}}` placeholders via
 * `Promise.all`, and each `resolveCredential` looked the id up one name at a
 * time; D1 still ran those as sequential spans. A lone lookup still uses the
 * single-name query.
 */
const pendingIntegrationCredentialIdBatches = new WeakMap<
	D1Database,
	Array<PendingIntegrationCredentialIdRequest>
>()

export async function getIntegrationCredentialId(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<string | null> {
	const db = input.db
	return await new Promise<string | null>((resolve) => {
		const pending = pendingIntegrationCredentialIdBatches.get(db)
		if (pending) {
			pending.push({
				userId: input.userId,
				name: input.name,
				resolve,
			})
			return
		}
		pendingIntegrationCredentialIdBatches.set(db, [
			{
				userId: input.userId,
				name: input.name,
				resolve,
			},
		])
		queueMicrotask(() => {
			deferWork('integration-credential-id-batch-failed', () =>
				flushIntegrationCredentialIdBatch(db),
			)
		})
	})
}

async function loadIntegrationCredentialId(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<string | null> {
	const row = await input.db
		.prepare(
			`SELECT id FROM user_integrations
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(input.userId, input.name)
		.first<{ id: string }>()
	return row?.id ?? null
}

/**
 * Fresh D1 read of live integration credential ids for `names` under one
 * owner. Chunks to stay within D1's bound-parameter cap (one binding for
 * user id). Missing and soft-deleted names are omitted from the map.
 */
async function loadIntegrationCredentialIdsByNames(input: {
	db: D1Database
	userId: string
	names: ReadonlyArray<string>
}): Promise<Map<string, string>> {
	const byName = new Map<string, string>()
	if (input.names.length === 0) return byName
	const nameChunks = chunkArray([...input.names], maxD1BoundParameters - 1)
	for (const names of nameChunks) {
		const placeholders = names.map(() => '?').join(', ')
		const { results } = await input.db
			.prepare(
				`SELECT id, name FROM user_integrations
				WHERE user_id = ? AND name IN (${placeholders})${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, ...names)
			.all<{ id: string; name: string }>()
		for (const row of results ?? []) {
			byName.set(row.name, row.id)
		}
	}
	return byName
}

async function flushIntegrationCredentialIdBatch(db: D1Database) {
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

	// Each waiting lookup adopts its owner's read, so one D1 error rejects
	// only that owner's callers, not unrelated lookups in the same flush.
	await Promise.allSettled(
		[...byUserId.entries()].map(([userId, requests]) => {
			const uniqueNames = [...new Set(requests.map((request) => request.name))]
			const [singleName] = uniqueNames
			const byName: Promise<ReadonlyMap<string, string | null>> =
				uniqueNames.length === 1 && singleName
					? loadIntegrationCredentialId({ db, userId, name: singleName }).then(
							(credentialId) => new Map([[singleName, credentialId]]),
						)
					: loadIntegrationCredentialIdsByNames({
							db,
							userId,
							names: uniqueNames,
						})
			for (const request of requests) {
				request.resolve(
					byName.then(
						(credentialIds) => credentialIds.get(request.name) ?? null,
					),
				)
			}
			return byName
		}),
	)
}

export type IntegrationConnectTarget = {
	credentialId: string
	grantVersion: number
	provider: string | null
	appSlug: string | null
	platformAppSlug: string | null
	appOwnerId: string | null
	scopesJson: string
	requiredHostsJson: string
	accountLabel: string | null
	description: string
	hasAccessToken: number
}

/** Snapshot before any provider check. The audit only needs to know whether a value existed. */
export async function readIntegrationConnectTarget(input: {
	db: D1Database
	userId: string
	name: string
}) {
	return input.db
		.prepare(
			`SELECT id AS credentialId, oauth_grant_version AS grantVersion, provider,
			app_slug AS appSlug, platform_app_slug AS platformAppSlug,
			app_owner_id AS appOwnerId, scopes_json AS scopesJson, required_hosts_json AS requiredHostsJson,
			account_label AS accountLabel, description,
			access_token_encrypted IS NOT NULL AS hasAccessToken
		FROM user_integrations WHERE user_id = ? AND name = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, input.name)
		.first<IntegrationConnectTarget>()
}

export async function getIntegrationCredentialCiphertexts(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<{
	credentialId: string
	accessTokenEncrypted: string | null
	refreshTokenEncrypted: string | null
	grantVersion: number
	pendingSourceId: string | null
} | null> {
	const row = await input.db
		.prepare(
			`SELECT id, access_token_encrypted, refresh_token_encrypted,
				oauth_grant_version, pending_source_id
			FROM user_integrations
			WHERE user_id = ? AND name = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(input.userId, input.name)
		.first<{
			id: string
			access_token_encrypted: string | null
			refresh_token_encrypted: string | null
			oauth_grant_version: number
			pending_source_id: string | null
		}>()
	if (!row) return null
	return {
		credentialId: row.id,
		accessTokenEncrypted: row.access_token_encrypted,
		refreshTokenEncrypted: row.refresh_token_encrypted,
		grantVersion: row.oauth_grant_version,
		pendingSourceId: row.pending_source_id,
	}
}

/**
 * The refresh token a lease holder may send. It reads only while the lease is
 * still held and the access token is the one the holder saw before claiming,
 * so a reconnect in between never has its tokens sent or replaced.
 */
export async function getIntegrationRefreshTokenCiphertextForLease(input: {
	db: D1Database
	userId: string
	name: string
	leaseId: string
	accessTokenEncrypted: string | null
}): Promise<
	| { held: true; refreshTokenEncrypted: string | null }
	| { held: false; savedAt: string | null }
> {
	const row = await input.db
		.prepare(
			`SELECT refresh_token_encrypted
			FROM user_integrations
			WHERE user_id = ? AND name = ? AND token_refresh_lease_id = ?
				AND access_token_encrypted IS ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(input.userId, input.name, input.leaseId, input.accessTokenEncrypted)
		.first<{ refresh_token_encrypted: string | null }>()
	if (row)
		return { held: true, refreshTokenEncrypted: row.refresh_token_encrypted }
	const current = await input.db
		.prepare(
			`SELECT COALESCE(token_refreshed_at, updated_at) AS saved_at
			FROM user_integrations
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(input.userId, input.name)
		.first<{ saved_at: string | null }>()
	return { held: false, savedAt: current?.saved_at ?? null }
}

type IntegrationCredentialWrite = {
	db: D1Database
	userId: string
	name: string
	accessTokenEncrypted: string
	refreshTokenEncrypted: string | null
	refreshPolicy: IntegrationRefreshPolicy
	grantedScopes?: GrantedScopes | null
	connectTarget?: IntegrationConnectTarget | null
	/** When set, the write only lands while this refresh lease is still held. */
	refreshLeaseId?: string
	resetRefreshToken?: boolean
}

export async function updateIntegrationCredentialCiphertexts(
	input: IntegrationCredentialWrite,
): Promise<{ written: boolean }> {
	const result = await integrationCredentialStatement(input).run()
	return { written: result.meta.changes > 0 }
}

function integrationCredentialStatement(
	input: IntegrationCredentialWrite & { afterConnectionWrite?: boolean },
) {
	const now = new Date().toISOString()
	const leaseFence =
		input.refreshLeaseId === undefined ? '' : ' AND token_refresh_lease_id = ?'
	const target = input.connectTarget
	const connectFence = target
		? ' AND id = ? AND oauth_grant_version = ? AND app_slug IS ? AND platform_app_slug IS ? AND deleting_at IS NULL'
		: ''
	// Only a refresh can omit scope and still describe the same grant. Write
	// observations under the token's lease so a late response changes neither.
	const grant = input.grantedScopes
	const keepGrant = input.refreshLeaseId !== undefined && grant === undefined
	const grantUpdate = keepGrant
		? ''
		: `,
				granted_scopes_json = ?,
				granted_scopes_source = ?,
				granted_scopes_checked_at = ?`
	// A connect or manual token save replaces the grant, so it ends any
	// in-flight refresh: that refresher's lease-fenced write must not put the
	// old grant's tokens back over these.
	const leaseRelease =
		input.refreshLeaseId === undefined
			? `,
				token_refresh_lease_id = NULL,
				token_refresh_lease_expires_at = NULL,
				refresh_rotation_uncertain = 0,
				oauth_grant_version = oauth_grant_version + 1,
				pending_source_org_id = NULL,
				pending_source_id = NULL,
				pending_source_grant_version = NULL,
				pending_source_access_revision = NULL`
			: ''
	// Stamp connected_at on first successful token write (user-lane OAuth
	// connect used to leave it null). COALESCE keeps the original connect
	// time across refreshes and reconnect token rotates.
	// Some providers omit the refresh token on subsequent consent. A new
	// verified grant must never inherit one from another account or scope set.
	// Keep this decision in the same write as the new access token. An
	// ordinary renewal still retains the refresh token unless it rotates.
	const priorRefresh = input.resetRefreshToken
		? 'NULL'
		: input.refreshLeaseId === undefined && input.refreshTokenEncrypted === null
			? `CASE WHEN EXISTS (
			SELECT 1 FROM platform_oauth_apps AS app
			WHERE app.slug = user_integrations.platform_app_slug
				AND ${verifiedGrantSql}
		) THEN NULL ELSE refresh_token_encrypted END`
			: 'refresh_token_encrypted'
	return input.db
		.prepare(
			`UPDATE user_integrations
			SET access_token_encrypted = ?,
				refresh_token_encrypted = COALESCE(?, ${priorRefresh}),
				refresh_policy = ?,
				auth_failed_at = NULL,
				auth_failed_reason = NULL,
				auth_failed_provider_error = NULL,
				auth_failed_provider_description = NULL,
				auth_failed_http_status = NULL,
				auth_failed_reconnectable = NULL,
				connected_at = COALESCE(connected_at, ?),
				updated_at = ?${grantUpdate}${leaseRelease}
			WHERE user_id = ? AND name = ?${leaseFence}${connectFence}${andLiveDeletedAtSql()}
				${input.afterConnectionWrite ? 'AND changes() > 0 RETURNING id' : ''}`,
		)
		.bind(
			input.accessTokenEncrypted,
			input.refreshTokenEncrypted,
			input.refreshPolicy,
			now,
			now,
			...(keepGrant
				? []
				: [
						grant ? JSON.stringify(grant.scopes) : null,
						grant?.source ?? null,
						grant?.checkedAt ?? null,
					]),
			input.userId,
			input.name,
			...(input.refreshLeaseId === undefined ? [] : [input.refreshLeaseId]),
			...(target
				? [
						target.credentialId,
						target.grantVersion,
						target.appSlug,
						target.platformAppSlug,
					]
				: []),
		)
}

/**
 * Drops a connection's refresh token and any in-flight refresh lease. Used when
 * the connection moves to a different OAuth app identity, so the old
 * provider's refresh token is never sent to the new token endpoint.
 */
export async function clearIntegrationRefreshToken(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<void> {
	await clearIntegrationRefreshTokenStatement(input).run()
}

function clearIntegrationRefreshTokenStatement(input: {
	db: D1Database
	userId: string
	name: string
	afterAppWrite?: boolean
}) {
	return input.db
		.prepare(
			`UPDATE user_integrations
			SET refresh_token_encrypted = NULL,
				token_refresh_lease_id = NULL,
				token_refresh_lease_expires_at = NULL,
				oauth_grant_version = oauth_grant_version + 1,
				updated_at = ?
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
				AND NOT EXISTS (SELECT 1 FROM platform_oauth_apps AS app
					WHERE app.slug = user_integrations.platform_app_slug AND ${verifiedGrantSql})
				${input.afterAppWrite ? 'AND changes() > 0' : ''}`,
		)
		.bind(new Date().toISOString(), input.userId, input.name)
}

/** Live connection names and MCP server names share the by-name namespace. */
export async function isIntegrationNameTaken(input: {
	db: D1Database
	userId: string
	name: string
}): Promise<boolean> {
	// Soft-deleted connection rows keep their primary key, so they block too.
	const row = await input.db
		.prepare(
			`SELECT 1 AS taken FROM user_integrations WHERE user_id = ? AND name = ?
			UNION ALL
			SELECT 1 AS taken FROM mcp_server_settings
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(input.userId, input.name, input.userId, input.name)
		.first<{ taken: number }>()
	return row != null
}

/**
 * Renames a connection row in place with its tokens re-sealed under the new
 * name. The write lands only while the row still has the name and tokens the
 * caller read and no refresh lease is held, so a concurrent refresh or
 * reconnect is never overwritten.
 */
export async function renameIntegrationConnectionRow(input: {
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
}): Promise<{ written: boolean }> {
	const now = new Date().toISOString()
	const result = await input.db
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
		.run()
	return { written: result.meta.changes > 0 }
}

export type OauthClientSecretBinding = Pick<
	UserOauthApp,
	| 'slug'
	| 'clientId'
	| 'tokenUrl'
	| 'authorizeUrl'
	| 'deviceAuthorizationUrl'
	| 'tokenExchangeStyle'
>

/** Loads the secret only when the stored app still matches the selected configuration. */
export async function getOauthAppClientSecretCiphertext(input: {
	db: D1Database
	userId: string
	app: OauthClientSecretBinding
}): Promise<string | null> {
	const { app } = input
	const row = await input.db
		.prepare(
			`SELECT client_secret_encrypted
			FROM user_oauth_apps
			WHERE user_id = ? AND slug = ?
				AND client_id IS ? AND token_url IS ? AND authorize_url IS ?
				AND device_authorization_url IS ? AND token_exchange_style IS ?
			${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(
			input.userId,
			app.slug,
			app.clientId,
			app.tokenUrl,
			app.authorizeUrl,
			app.deviceAuthorizationUrl,
			app.tokenExchangeStyle,
		)
		.first<{ client_secret_encrypted: string | null }>()
	return row?.client_secret_encrypted ?? null
}

export async function updateOauthAppClientSecretCiphertext(input: {
	db: D1Database
	userId: string
	slug: string
	clientSecretEncrypted: string
}): Promise<void> {
	const now = new Date().toISOString()
	await input.db
		.prepare(
			`UPDATE user_oauth_apps
			SET client_secret_encrypted = ?, updated_at = ?
			WHERE user_id = ? AND slug = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.clientSecretEncrypted, now, input.userId, input.slug)
		.run()
}

export async function updateIntegrationUsage(input: {
	db: D1Database
	userId: string
	name: string
	usageMode: IntegrationUsageMode
	allowedPackageIds: Array<string>
	pinned?: { id: string; appOwnerId: string }
	/** Statements committed in the same D1 batch, around the update. */
	around?: TemporaryGrantStatements | null
	/** Write only over this stored list, for a list built from an earlier read. */
	previousPackageIds?: Array<string>
}): Promise<boolean> {
	const now = new Date().toISOString()
	// D1 can count trigger writes in meta.changes. Check the matched row itself.
	const update = input.db
		.prepare(
			`UPDATE user_integrations
			SET usage_mode = ?,
				allowed_packages_json = ?,
				updated_at = ?
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			${input.pinned ? 'AND id = ? AND app_owner_id = ?' : ''}
			${
				input.previousPackageIds
					? `AND CASE WHEN json_valid(allowed_packages_json)
						THEN json(allowed_packages_json) ELSE allowed_packages_json END = json(?)`
					: ''
			}
			RETURNING id`,
		)
		.bind(
			input.usageMode,
			stringifyAllowedPackages(input.allowedPackageIds),
			now,
			input.userId,
			input.name,
			...(input.pinned ? [input.pinned.id, input.pinned.appOwnerId] : []),
			...(input.previousPackageIds
				? [stringifyAllowedPackages(input.previousPackageIds)]
				: []),
		)
	if (!input.around) return (await update.first()) !== null
	const results = await input.db.batch([
		input.around.before,
		update,
		input.around.after,
	])
	return (results[1]?.results.length ?? 0) > 0
}

function mapOauthAppRow(row: UserOauthAppRow): UserOauthApp {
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
		authFailureDetection: parseAuthFailureDetectionJson(
			row.auth_failure_detection_json,
		),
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

/**
 * Changes the scopes one platform connection requests on its next connect.
 * Touches only that connection row: the platform app's default and allowed
 * scopes and every sibling connection keep their own lists.
 */
export async function updatePlatformIntegrationRequestedScopes(input: {
	db: D1Database
	userId: string
	name: string
	scopes: Array<string>
}): Promise<boolean> {
	const result = await input.db
		.prepare(
			`UPDATE user_integrations
			SET scopes_json = ?, updated_at = ?
			WHERE user_id = ? AND name = ? AND platform_app_slug IS NOT NULL${andLiveDeletedAtSql()}`,
		)
		.bind(
			JSON.stringify(input.scopes),
			new Date().toISOString(),
			input.userId,
			input.name,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

function mapIntegrationRow(row: UserIntegrationRow): UserIntegrationConnection {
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

export async function writeIntegrationAuthFailure(input: {
	db: D1Database
	userId: string
	name: string
	expectedCredentialId?: string
	/** A reconnect can reuse both the credential id and a null refresh time. */
	expectedGrantVersion?: number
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
}): Promise<boolean> {
	const now = input.occurredAt ?? new Date().toISOString()
	const result = await input.db
		.prepare(
			`UPDATE user_integrations
			SET auth_failed_at = ?,
				auth_failed_reason = ?,
				auth_failed_provider_error = ?,
				auth_failed_provider_description = ?,
				auth_failed_http_status = ?,
				auth_failed_reconnectable = ?,
				updated_at = ?
			WHERE user_id = ? AND name = ? AND token_refreshed_at IS ?
				AND (? IS NULL OR id = ?)
				AND (? IS NULL OR oauth_grant_version = ?)${andLiveDeletedAtSql()}`,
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
			input.expectedCredentialId ?? null,
			input.expectedCredentialId ?? null,
			input.expectedGrantVersion ?? null,
			input.expectedGrantVersion ?? null,
		)
		.run()
	return result.meta.changes === 1
}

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
export async function claimIntegrationTokenRefreshLease(input: {
	db: D1Database
	userId: string
	name: string
	expectedCredentialId?: string
	leaseId: string
	expectedTokenRefreshedAt: string | null
	now: Date
	leaseMs: number
}): Promise<IntegrationTokenRefreshLeaseClaim> {
	const nowIso = input.now.toISOString()
	const expiresAt = new Date(input.now.getTime() + input.leaseMs).toISOString()
	// A crashed holder may have rotated at the provider before saving. Carry
	// that uncertainty through takeover, even if the retry later succeeds.
	const claim = await input.db
		.prepare(
			`UPDATE user_integrations
			SET token_refresh_lease_id = ?,
				token_refresh_lease_expires_at = ?,
				refresh_rotation_uncertain = refresh_rotation_uncertain OR token_refresh_lease_id IS NOT NULL
			WHERE user_id = ? AND name = ?
				AND (? IS NULL OR id = ?)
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
			input.expectedCredentialId ?? null,
			input.expectedCredentialId ?? null,
			input.expectedTokenRefreshedAt,
			nowIso,
		)
		.run()
	if (claim.meta.changes === 1) return { status: 'claimed' }
	const row = await input.db
		.prepare(
			`SELECT token_refreshed_at
			FROM user_integrations
			WHERE user_id = ? AND name = ? AND (? IS NULL OR id = ?)${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(
			input.userId,
			input.name,
			input.expectedCredentialId ?? null,
			input.expectedCredentialId ?? null,
		)
		.first<{ token_refreshed_at: string | null }>()
	if (!row) return { status: 'missing' }
	if (row.token_refreshed_at === input.expectedTokenRefreshedAt) {
		return { status: 'held' }
	}
	if (row.token_refreshed_at === null) return { status: 'stale' }
	return { status: 'refreshed', tokenRefreshedAt: row.token_refreshed_at }
}

export async function releaseIntegrationTokenRefreshLease(input: {
	db: D1Database
	userId: string
	name: string
	leaseId: string
	rotationUncertain?: boolean
}): Promise<void> {
	await input.db
		.prepare(
			`UPDATE user_integrations
			SET token_refresh_lease_id = NULL,
				token_refresh_lease_expires_at = NULL,
				refresh_rotation_uncertain = refresh_rotation_uncertain OR ?
			WHERE user_id = ? AND name = ? AND token_refresh_lease_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(
			Number(!!input.rotationUncertain),
			input.userId,
			input.name,
			input.leaseId,
		)
		.run()
}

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
		const joined: JoinedIntegration = {
			lane: 'platform',
			grantVersion: row.oauth_grant_version,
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
				token_options_json: row.p_token_options_json,
				scope_separator: row.p_scope_separator,
				extra_authorize_params_json: row.p_extra_authorize_params_json ?? '{}',
				allowed_scopes_json: row.p_allowed_scopes_json ?? '[]',
				default_scopes_json: row.p_default_scopes_json ?? '[]',
				required_hosts_json: row.p_required_hosts_json ?? '[]',
				auth_failure_detection_json: row.p_auth_failure_detection_json ?? null,
				enabled: row.p_enabled ?? 0,
				visibility: row.p_visibility ?? 'draft',
				logo_key: row.p_logo_key ?? null,
				logo_content_type: row.p_logo_content_type ?? null,
				created_at: row.p_created_at ?? '',
				updated_at: row.p_updated_at ?? '',
			}),
			connection,
		}
		const route = joined.app.tokenOptions?.apiRoute
		if (route) {
			connection.requiredHosts = readGrantList(row.required_hosts_json)
			joined.app.apiBaseUrl = apiRouteBaseUrl(route, connection.requiredHosts)
		}
		return joined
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
			auth_failure_detection_json: row.a_auth_failure_detection_json ?? null,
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
	try {
		const parsed: unknown = JSON.parse(raw)
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {}
		}
		const result: Record<string, string> = {}
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value === 'string') result[key] = value
		}
		return result
	} catch {
		return {}
	}
}
