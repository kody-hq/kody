import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { parseJsonStringArray } from '@kody-internal/shared/json-parsing.ts'
import { userOauthAppCredentialContext } from '#worker/secrets/crypto.ts'
import { resolveTokenExchangeStyle } from '#worker/integrations/oauth-token-exchange.ts'
import {
	type OAuthTransferTokens,
	resealOAuthTransferTokens,
} from '#worker/integrations/pending-oauth-transfer.ts'
import { integrationConnectionDeleteStatements } from '#worker/integrations/repo.ts'
import {
	matchingOAuthClientSecrets,
	resealOAuthCredential,
} from '#worker/org-transfer/reencrypt.ts'
import type { OrgTransferRow } from '#worker/org-transfer/snapshot.ts'
import {
	reviewCredentialRemoval,
	credentialSourceUsagePage,
	driveCredentialSourceUsageScan,
	scanCredentialSourceUsage,
} from '#worker/package-transfer/credentials.ts'

type OAuthConnectionRow = OrgTransferRow &
	OAuthTransferTokens & {
		app_slug: string | null
		platform_app_slug: string | null
		app_owner_id: string | null
		account_label: string | null
		provider: string | null
		scopes_json: string
		usage_mode: 'any' | 'packages'
		allowed_packages_json: string
		connected_at: string | null
		auth_failed_at: string | null
		token_refresh_lease_id: string | null
	}

type OAuthAppRow = {
	slug: string
	provider: string
	flow: string
	enabled?: number
	client_id: string
	token_url: string
	token_exchange_style?: string | null
	client_secret_encrypted: string | null
	updated_at: string
}

export async function matchingOAuthCopyApp(input: {
	env: Env
	source: OAuthAppRow
	target: OAuthAppRow
	sourceOwner: string
	targetOwner: string
}) {
	const { env, source, target, sourceOwner, targetOwner } = input
	return (
		source.provider === target.provider &&
		source.flow === target.flow &&
		source.client_id.trim() === target.client_id.trim() &&
		source.token_url === target.token_url &&
		resolveTokenExchangeStyle({
			tokenUrl: source.token_url,
			tokenExchangeStyle: source.token_exchange_style,
		}) ===
			resolveTokenExchangeStyle({
				tokenUrl: target.token_url,
				tokenExchangeStyle: target.token_exchange_style,
			}) &&
		(
			await matchingOAuthClientSecrets({
				env,
				source: {
					ciphertext: source.client_secret_encrypted,
					context: userOauthAppCredentialContext(
						ownerIdFromStored(sourceOwner),
						source.slug,
					),
				},
				target: {
					ciphertext: target.client_secret_encrypted,
					context: userOauthAppCredentialContext(
						ownerIdFromStored(targetOwner),
						target.slug,
					),
				},
			})
		).ok
	)
}

export type OAuthCopyItem = {
	source: OAuthConnectionRow
	app: OAuthAppRow
	target: OAuthConnectionRow | null
	targetApp: OAuthAppRow | null
	allowedPackages: Array<string>
	skippedPackages: Array<string>
}

export function describeOAuthCopy(item: OAuthCopyItem) {
	const { source, app, target } = item
	return {
		source_id: source.id,
		target_id: target?.id ?? null,
		name: target?.name ?? source.name,
		kind: source.platform_app_slug
			? ('platform_oauth' as const)
			: ('byo_oauth' as const),
		app: {
			slug: app.slug,
			configuration: source.platform_app_slug
				? ('shared_platform_app' as const)
				: ('target_owned_clone' as const),
			flow: app.flow,
			has_client_secret: Boolean(app.client_secret_encrypted),
		},
		provider: source.provider ?? app.provider,
		account_label: source.account_label,
		requested_scopes: parseJsonStringArray(source.scopes_json),
		granted_scopes:
			source.granted_scopes_json === null
				? null
				: parseJsonStringArray(source.granted_scopes_json),
		refresh_policy: source.refresh_policy,
		allowed_package_ids: item.allowedPackages,
		skipped_allowed_package_ids: item.skippedPackages,
	}
}

export async function readOAuthCopySource(
	db: D1Database,
	owner: string,
	id: string,
) {
	return db
		.prepare(
			`SELECT rowid AS __rowid, * FROM user_integrations
		WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND deleting_at IS NULL`,
		)
		.bind(owner, id)
		.first<OAuthConnectionRow>()
}

export async function readOAuthCopyTarget(db: D1Database, sourceId: string) {
	return db
		.prepare(
			`SELECT rowid AS __rowid, * FROM user_integrations
		WHERE pending_source_id = ? AND deleted_at IS NULL AND deleting_at IS NULL`,
		)
		.bind(sourceId)
		.first<OAuthConnectionRow>()
}

export async function readOAuthCopyApp(input: {
	db: D1Database
	owner: string
	userSlug: string | null
	platformSlug: string | null
}) {
	const { db, owner, userSlug, platformSlug } = input
	return platformSlug
		? db
				.prepare('SELECT * FROM platform_oauth_apps WHERE slug = ?')
				.bind(platformSlug)
				.first<OAuthAppRow>()
		: db
				.prepare(`SELECT * FROM user_oauth_apps WHERE user_id = ? AND slug = ?
			AND deleted_at IS NULL AND deleting_at IS NULL`)
				.bind(owner, userSlug)
				.first<OAuthAppRow>()
}

export async function reviewOAuthCopyDependents(input: {
	env: Env
	from: { id: ReturnType<typeof ownerIdFromStored>; slug: string | null }
	to: { id: ReturnType<typeof ownerIdFromStored>; slug: string | null }
	connections: Array<OAuthConnectionRow>
	digestsOnly?: boolean
}) {
	const { env, connections } = input
	const from = { id: input.from.id, slug: input.from.slug ?? 'source' }
	const to = { id: input.to.id, slug: input.to.slug ?? 'target' }
	const credentialIds = new Set(connections.map(({ id }) => id))
	const packageIds = new Set<string>()
	const mappingSnapshot = await env.APP_DB.prepare(sourceMappingsSql)
		.bind(from.id, JSON.stringify([...credentialIds]))
		.first<{ mappings: string }>()
	const metadata = await reviewCredentialRemoval({ env, from, to, connections })
	const dependents = [...metadata.details.source_users]
	const warnings = [...metadata.warnings]
	const scanned = await driveCredentialSourceUsageScan({
		from,
		runPage: async (cursor) => {
			const page = await scanCredentialSourceUsage({
				env,
				from,
				credentialIds,
				packageIds,
				cursor,
				digestsOnly: input.digestsOnly,
			})
			dependents.push(...page.source_users)
			warnings.push(...page.warnings)
			return credentialSourceUsagePage(page)
		},
	})
	return {
		mappingSnapshot: mappingSnapshot?.mappings ?? null,
		dependents,
		warnings,
		blockers: [...metadata.blockers, ...scanned.refusals],
		digests: [...scanned.digests],
	}
}

const sourceMappingsSql = `SELECT json_group_array(json(mapping)) AS mappings FROM (
	SELECT json_array(id, package_id, need_key, target, person_user_id, enablement_id, credential_ids_json) AS mapping
	FROM credential_mappings AS m
	WHERE org_id = ? AND EXISTS (
		SELECT 1 FROM json_each(m.credential_ids_json) WHERE value IN (SELECT value FROM json_each(?))
	)
	ORDER BY id
)`

export function guardOAuthSourceMappings(
	db: D1Database,
	owner: string,
	ids: Array<string>,
	snapshot: string | null,
) {
	return db
		.prepare(
			`SELECT CASE WHEN (${sourceMappingsSql}) IS NOT ? THEN json('OAuth source mappings changed') END`,
		)
		.bind(owner, JSON.stringify(ids), snapshot)
}

function guardSource(db: D1Database, item: OAuthCopyItem, finalize: boolean) {
	const { source, app } = item
	return db
		.prepare(
			`SELECT CASE WHEN NOT EXISTS (
			SELECT 1 FROM user_integrations AS i
			WHERE i.id = ? AND i.user_id = ? AND i.name = ?
				AND i.deleted_at IS NULL AND i.deleting_at IS NULL
				AND i.pending_source_id IS NULL AND i.oauth_grant_version = ?
				AND i.access_token_encrypted IS ? AND i.refresh_token_encrypted IS ?
				AND i.updated_at = ? AND i.app_slug IS ? AND i.platform_app_slug IS ?
				AND i.app_owner_id IS ? AND i.auth_failed_at IS NULL
				${finalize ? 'AND i.token_refresh_lease_id IS NULL' : ''}
				AND EXISTS (${
					source.platform_app_slug
						? 'SELECT 1 FROM platform_oauth_apps WHERE slug = i.platform_app_slug AND enabled = 1 AND updated_at = ? AND client_secret_encrypted IS ?'
						: `SELECT 1 FROM user_oauth_apps WHERE slug = i.app_slug AND user_id = i.user_id
						AND deleted_at IS NULL AND deleting_at IS NULL AND updated_at = ? AND client_secret_encrypted IS ?`
				})
		) THEN json('OAuth transfer state changed') END`,
		)
		.bind(
			source.id,
			source.user_id,
			source.name,
			source.oauth_grant_version,
			source.access_token_encrypted,
			source.refresh_token_encrypted,
			source['updated_at'],
			source.app_slug,
			source.platform_app_slug,
			source.app_owner_id,
			app.updated_at,
			app.client_secret_encrypted,
		)
}

export async function prepareOAuthCopy(input: {
	env: Env
	item: OAuthCopyItem
	owner: string
	targetId: string
	cloneApp: boolean
	allowedPackages: Array<string>
	now: string
}) {
	const { env, item, owner, targetId, now } = input
	const { source, app } = item
	const db = env.APP_DB
	const sealed = await resealOAuthTransferTokens({
		env,
		source,
		target: { user_id: owner, name: source.name },
		includeRefresh: false,
	})
	const statements = [guardSource(db, item, false)]
	if (input.cloneApp) {
		const context = (id: string) =>
			userOauthAppCredentialContext(ownerIdFromStored(id), app.slug)
		const secret = app.client_secret_encrypted
			? await resealOAuthCredential({
					env,
					kind: 'client',
					ciphertext: app.client_secret_encrypted,
					fromContext: context(source.user_id),
					toContext: context(owner),
				})
			: null
		statements.push(
			db
				.prepare(
					`INSERT INTO user_oauth_apps (
				user_id, slug, provider, label, client_id, client_secret_encrypted,
				token_url, authorize_url, device_authorization_url, api_base_url,
				flow, use_pkce, token_exchange_style, scope_separator, extra_authorize_params_json,
				auth_failure_detection_json, created_at, updated_at
			)
			SELECT ?, slug, provider, label, client_id, ?, token_url, authorize_url,
				device_authorization_url, api_base_url, flow, use_pkce, token_exchange_style,
				scope_separator, extra_authorize_params_json, auth_failure_detection_json, ?, ?
			FROM user_oauth_apps WHERE user_id = ? AND slug = ? AND deleted_at IS NULL`,
				)
				.bind(owner, secret, now, now, source.user_id, app.slug),
		)
	}
	statements.push(
		db
			.prepare(
				`INSERT INTO user_integrations (
			id, user_id, name, app_slug, platform_app_slug, app_owner_id, account_label, description,
			scopes_json, granted_scopes_json, granted_scopes_source, granted_scopes_checked_at,
			required_hosts_json, connected_at, token_refreshed_at, access_token_encrypted,
			usage_mode, allowed_packages_json, refresh_policy, provider, inject_json,
			source_json, placement_json, created_at, updated_at,
			pending_source_org_id, pending_source_id, pending_source_grant_version, pending_source_access_revision
		)
		SELECT ?, ?, name, app_slug, platform_app_slug,
			CASE WHEN app_slug IS NOT NULL THEN ? END, account_label, description,
			scopes_json, granted_scopes_json, granted_scopes_source, granted_scopes_checked_at,
			${copiedHostsSql}, connected_at, token_refreshed_at, ?, ${copiedUsageModeSql},
			${withoutTemporaryPackagesSql('?')},
			refresh_policy, provider, inject_json, source_json, ${copiedPlacementSql}, ?, ?, user_id, id,
			oauth_grant_version, ?
		FROM user_integrations
		WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
			)
			.bind(
				targetId,
				owner,
				owner,
				sealed.access,
				JSON.stringify(input.allowedPackages),
				now,
				now,
				sealed.sourceRevision,
				source.user_id,
				source.id,
			),
	)
	return statements
}

const liveGrantSql = (dimension: string) =>
	`SELECT g.value FROM credential_temporary_grants g
	WHERE g.credential_id = user_integrations.id AND g.dimension = '${dimension}'
		AND g.ended_at IS NULL`

/** A copy never carries a temporary site, so it cannot turn permanent. */
const copiedHostsSql = `CASE WHEN json_valid(required_hosts_json) THEN (
	SELECT json_group_array(h.value) FROM json_each(required_hosts_json) h
	WHERE h.value NOT IN (${liveGrantSql('host')})
) ELSE required_hosts_json END`

const withoutTemporaryPackagesSql = (packages: string) =>
	`(SELECT json_group_array(p.value) FROM json_each(${packages}) p
	WHERE p.value NOT IN (${liveGrantSql('package')}))`

/** A list that only a temporary package turned on copies as any package. */
const copiedUsageModeSql = `CASE WHEN usage_mode = 'packages'
	AND ${withoutTemporaryPackagesSql(
		`CASE WHEN json_valid(allowed_packages_json) THEN allowed_packages_json ELSE '[]' END`,
	)} = '[]'
	AND EXISTS (${liveGrantSql('package')} AND g.previous_usage_mode = 'any')
	THEN 'any' ELSE usage_mode END`

// A merge patch with a null member removes that part.
const withoutTemporaryPartsSql = `json_patch(placement_json, (
	SELECT json_group_object(g.value, NULL) FROM credential_temporary_grants g
	WHERE g.credential_id = user_integrations.id AND g.dimension = 'placement'
		AND g.ended_at IS NULL
))`

/** Drops temporary placement parts; a part stays when it is the only one left. */
const copiedPlacementSql = `CASE
	WHEN placement_json IS NULL OR NOT json_valid(placement_json) THEN placement_json
	WHEN ${withoutTemporaryPartsSql} = '{}' THEN placement_json
	ELSE ${withoutTemporaryPartsSql} END`

export async function prepareOAuthFinalize(
	env: Env,
	item: OAuthCopyItem,
	now: string,
) {
	const { source, target, targetApp } = item
	if (!target) throw new Error('No pending OAuth transfer.')
	const db = env.APP_DB
	const sealed = await resealOAuthTransferTokens({
		env,
		source,
		target,
		includeRefresh: true,
	})
	return [
		guardSource(db, item, true),
		db
			.prepare(
				`SELECT CASE WHEN NOT EXISTS (
				SELECT 1 FROM user_integrations AS i
				WHERE i.id = ? AND i.user_id = ? AND i.name = ? AND i.deleted_at IS NULL
					AND i.deleting_at IS NULL AND i.pending_source_id = ? AND i.pending_source_org_id = ?
					AND i.pending_source_grant_version = ? AND i.updated_at = ?
					AND i.access_token_encrypted IS ? AND i.app_slug IS ? AND i.platform_app_slug IS ?
					${
						targetApp
							? `AND EXISTS (SELECT 1 FROM user_oauth_apps
						WHERE slug = i.app_slug AND user_id = i.user_id AND deleted_at IS NULL
							AND deleting_at IS NULL AND updated_at = ? AND client_secret_encrypted IS ?)`
							: ''
					}
			) THEN json('OAuth transfer state changed') END`,
			)
			.bind(
				target.id,
				target.user_id,
				target.name,
				source.id,
				source.user_id,
				source.oauth_grant_version,
				target['updated_at'],
				target.access_token_encrypted,
				target.app_slug,
				target.platform_app_slug,
				...(targetApp
					? [targetApp.updated_at, targetApp.client_secret_encrypted]
					: []),
			),
		db
			.prepare(
				`UPDATE user_integrations SET access_token_encrypted = ?, refresh_token_encrypted = ?,
				granted_scopes_json = ?, granted_scopes_source = ?, granted_scopes_checked_at = ?,
				refresh_policy = ?, token_refreshed_at = ?, updated_at = ?,
				pending_source_org_id = NULL, pending_source_id = NULL, pending_source_grant_version = NULL,
				pending_source_access_revision = NULL
			WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
			)
			.bind(
				sealed.access,
				sealed.refresh,
				source.granted_scopes_json,
				source.granted_scopes_source,
				source.granted_scopes_checked_at,
				source.refresh_policy,
				source.token_refreshed_at,
				now,
				target.user_id,
				target.id,
			),
		...integrationConnectionDeleteStatements({
			db,
			userId: source.user_id,
			name: source.name,
		}),
	]
}
