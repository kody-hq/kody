import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { userIntegrationCredentialContext } from '#worker/secrets/crypto.ts'
import { resealOAuthCredential } from '#worker/org-transfer/reencrypt.ts'
import { isOrgActive } from '#worker/orgs/repo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type { IntegrationRefreshPolicy } from './refresh-policy.ts'

export type OAuthTransferTokens = {
	id: string
	user_id: string
	name: string
	access_token_encrypted: string | null
	refresh_token_encrypted: string | null
	refresh_policy: IntegrationRefreshPolicy | null
	token_refreshed_at: string | null
	granted_scopes_json: string | null
	granted_scopes_source: string | null
	granted_scopes_checked_at: string | null
	oauth_grant_version: number
	pending_source_org_id: string | null
	pending_source_id: string | null
	pending_source_grant_version: number | null
	pending_source_access_revision: string | null
}

export async function readOAuthTransferTokens(
	db: D1Database,
	orgId: string,
	id: string,
) {
	return db
		.prepare(
			`SELECT id, user_id, name, access_token_encrypted, refresh_token_encrypted,
				refresh_policy, token_refreshed_at, oauth_grant_version,
				granted_scopes_json, granted_scopes_source, granted_scopes_checked_at,
				pending_source_org_id, pending_source_id, pending_source_grant_version,
				pending_source_access_revision
			FROM user_integrations WHERE user_id = ? AND id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
		)
		.bind(orgId, id)
		.first<OAuthTransferTokens>()
}

export async function resealOAuthTransferTokens(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	source: OAuthTransferTokens
	target: { user_id: string; name: string }
	includeRefresh: boolean
}) {
	const { env, source, target } = input
	if (!source.access_token_encrypted) throw new Error('No OAuth grant to seal.')
	const from = userIntegrationCredentialContext(
		ownerIdFromStored(source.user_id),
		source.name,
	)
	const to = userIntegrationCredentialContext(
		ownerIdFromStored(target.user_id),
		target.name,
	)
	const reseal = (kind: 'access' | 'refresh', ciphertext: string) =>
		resealOAuthCredential({
			env,
			kind,
			ciphertext,
			fromContext: from,
			toContext: to,
		})
	return {
		access: await reseal('access', source.access_token_encrypted),
		refresh:
			input.includeRefresh && source.refresh_token_encrypted
				? await reseal('refresh', source.refresh_token_encrypted)
				: null,
		sourceRevision: await sha256Hex(source.access_token_encrypted),
	}
}

export async function readPendingOAuthSource(
	db: D1Database,
	target: OAuthTransferTokens,
) {
	if (
		!target.pending_source_org_id ||
		!target.pending_source_id ||
		!(await isOrgActive(db, ownerIdFromStored(target.pending_source_org_id)))
	)
		return null
	const source = await readOAuthTransferTokens(
		db,
		target.pending_source_org_id,
		target.pending_source_id,
	)
	if (
		!source?.access_token_encrypted ||
		source.pending_source_id ||
		source.oauth_grant_version !== target.pending_source_grant_version
	)
		return null
	return source
}

export async function syncPendingOAuthAccess(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	target: OAuthTransferTokens
	source: OAuthTransferTokens
}) {
	const { env, source, target } = input
	const sealed = await resealOAuthTransferTokens({
		env,
		source,
		target,
		includeRefresh: false,
	})
	const result = await env.APP_DB.prepare(
		`UPDATE user_integrations
		SET access_token_encrypted = ?, pending_source_access_revision = ?,
			granted_scopes_json = ?, granted_scopes_source = ?, granted_scopes_checked_at = ?,
			token_refreshed_at = ?, updated_at = ?
		WHERE id = ? AND user_id = ? AND name = ? AND deleting_at IS NULL
			AND pending_source_id = ? AND access_token_encrypted IS ?
			${andLiveDeletedAtSql()}
			AND EXISTS (
				SELECT 1 FROM user_integrations AS source
				WHERE source.id = ? AND source.user_id = ?
					AND source.access_token_encrypted = ? AND source.deleting_at IS NULL
					AND source.oauth_grant_version = user_integrations.pending_source_grant_version
					${andLiveDeletedAtSql('source')}
			)`,
	)
		.bind(
			sealed.access,
			sealed.sourceRevision,
			source.granted_scopes_json,
			source.granted_scopes_source,
			source.granted_scopes_checked_at,
			source.token_refreshed_at,
			new Date().toISOString(),
			target.id,
			target.user_id,
			target.name,
			source.id,
			target.access_token_encrypted,
			source.id,
			source.user_id,
			source.access_token_encrypted,
		)
		.run()
	return result.meta.changes === 1
}
