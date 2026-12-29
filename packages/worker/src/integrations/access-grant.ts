import { McpCallerError } from '#worker/errors/caller-error.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	parsePlatformTokenOptions,
	readGrantList,
} from './platform-token-options.ts'
import { platformScopeGrantMatches } from './platform-scope-check.ts'
import {
	accountHost,
	apiRouteMatchesIssuer,
	routeRefusal,
} from './platform-api-route.ts'

type AccessGrantRow = {
	id: string
	access_token_encrypted: string | null
	platform_app_slug: string | null
	required_hosts_json: string
	token_url: string | null
	scopes_json: string
	granted_scopes_json: string | null
	granted_scopes_source: string | null
	granted_scopes_checked_at: string | null
	enabled: number | null
	token_options_json: string | null
	allowed_scopes_json: string | null
}

function needsConsent(): never {
	throw new McpCallerError(
		'Kody cannot confirm the current permissions for this connection. Review access and sign in again.',
	)
}

/** Read the current permission policy and the ciphertext it governs as one
 * snapshot. Only the host decrypts it, after checking the stored grant. */
export async function readIntegrationAccessGrant(input: {
	db: D1Database
	userId: string
	name: string
	requestOrigin?: string
}) {
	const row = await input.db
		.prepare(
			`SELECT i.id, i.access_token_encrypted, i.platform_app_slug, i.scopes_json,
				i.granted_scopes_json, i.granted_scopes_source, i.granted_scopes_checked_at,
				i.required_hosts_json, p.token_url, p.enabled, p.token_options_json, p.allowed_scopes_json
			FROM user_integrations i
			LEFT JOIN platform_oauth_apps p ON p.slug = i.platform_app_slug
			WHERE i.user_id = ? AND i.name = ? AND i.deleting_at IS NULL${andLiveDeletedAtSql('i')}
			LIMIT 1`,
		)
		.bind(input.userId, input.name)
		.first<AccessGrantRow>()
	if (!row) return null
	const options = parsePlatformTokenOptions(row.token_options_json)
	if (
		row.platform_app_slug &&
		(row.enabled == null || (row.token_options_json !== null && !options))
	)
		needsConsent()
	if (options?.requireExactScopes) {
		const requested = readGrantList(row.scopes_json)
		const allowed = new Set(readGrantList(row.allowed_scopes_json))
		if (
			row.enabled !== 1 ||
			!row.granted_scopes_checked_at ||
			row.granted_scopes_source !== 'token-response' ||
			!requested.every((scope) => allowed.has(scope)) ||
			!platformScopeGrantMatches({
				requested,
				renewal: {
					scopes: readGrantList(row.granted_scopes_json),
					source: row.granted_scopes_source,
					checkedAt: row.granted_scopes_checked_at,
				},
				payload: {},
			})
		)
			needsConsent()
	}
	if (options?.apiRoute) {
		const host = accountHost(
			options.apiRoute,
			readGrantList(row.required_hosts_json),
		)
		if (
			row.enabled !== 1 ||
			!row.token_url ||
			!apiRouteMatchesIssuer(options.apiRoute, row.token_url) ||
			!host ||
			input.requestOrigin !== 'https://' + host
		)
			throw new McpCallerError(routeRefusal)
	}
	return {
		credentialId: row.id,
		accessTokenEncrypted: row.access_token_encrypted,
	}
}
