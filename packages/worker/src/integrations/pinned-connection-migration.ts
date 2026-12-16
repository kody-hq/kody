import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import { bumpUsableCredentialsGeneration } from '#worker/credentials/credential-read-generation.ts'
import { isSealedTokenName } from '#worker/credentials/sealed-token.ts'
import { resealOAuthCredential } from '#worker/org-transfer/reencrypt.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { userIntegrationCredentialContext } from '#worker/secrets/crypto.ts'
import { pinnedConnectionManagePermissions } from './pinned-connection-grants.ts'
import { isIntegrationNameTaken } from './repo.ts'

type LegacyConnection = {
	id: string
	user_id: string
	name: string
	app_owner_id: string
	app_slug: string
	creator_id: string | null
	oauth_grant_version: number
	access_token_encrypted: string | null
	refresh_token_encrypted: string | null
}

const bindingReferences = [
	['credential_mappings', 'need_key', 'credential_ids_json'],
	['credential_mapping_proposals', 'proposal_json', 'approved_picks_json'],
	['enablements', 'credential_mapping_json', 'approval_json'],
	['package_app_grant_credential_mappings', 'need_key', 'credential_ids_json'],
	['package_app_credential_needs', 'payload_json'],
	['approval_bundles', 'items_json'],
	['secret_provider_bindings', 'door_secret_name', 'config_json'],
] as const

export async function scanPinnedConnectionNameReferences(
	db: D1Database,
	name: string,
) {
	const results = await db.batch<{ source: string; count: number }>(
		chunkArray(bindingReferences, 5).map((references) =>
			db
				.prepare(
					references
						.map(
							([table, ...columns]) =>
								`SELECT '${table}' AS source, COUNT(*) AS count FROM ${table} WHERE ${columns
									.map(
										(
											column,
										) => `(${column} = ?1 OR instr(${column}, ?2) > 0 OR instr(${column}, ?3) > 0
				OR instr(${column}, ?4) > 0)`,
									)
									.join(' OR ')}`,
						)
						.join(' UNION ALL '),
				)
				.bind(
					name,
					JSON.stringify(name),
					`{{integration-token:${name}}}`,
					`{{integration-refresh:${name}}}`,
				),
		),
	)
	return results.flatMap((result) =>
		result.results.filter((row) => row.count > 0),
	)
}

async function chooseName(
	db: D1Database,
	row: LegacyConnection,
	rename: string | undefined,
	reservedNames: ReadonlySet<string>,
) {
	const available = async (name: string) =>
		!reservedNames.has(`${row.app_owner_id}/${name}`) &&
		!(await isIntegrationNameTaken({ db, userId: row.app_owner_id, name }))
	if (rename !== undefined) {
		if (
			!rename ||
			rename.length > 100 ||
			canonicalIntegrationName(rename) !== rename ||
			isSealedTokenName(rename) ||
			!(await available(rename))
		)
			return null
		return rename
	}
	if (await available(row.name)) return row.name
	const fallback = canonicalIntegrationName(
		`${row.app_slug.slice(0, 60)}-${row.id}`,
	)
	return (await available(fallback)) ? fallback : null
}

async function findMoveBlockers(
	db: D1Database,
	row: LegacyConnection,
	personId: string,
) {
	const results = await db.batch<{ reason: string }>(
		[
			`SELECT 'missing_live_membership' AS reason WHERE NOT EXISTS (
			SELECT 1 FROM org_memberships m JOIN orgs o ON o.id = m.org_id
			JOIN user_oauth_apps a ON a.user_id = m.org_id
			WHERE m.org_id = ?1 AND m.user_id = ?2 AND m.deleted_at IS NULL
				AND o.deleted_at IS NULL AND a.deleted_at IS NULL AND a.slug = ?3
		)
		UNION ALL SELECT 'existing_member_connection' WHERE EXISTS (
			SELECT 1 FROM user_integrations WHERE user_id = ?1 AND app_slug = ?3
				AND connected_by_user_id = ?2 AND member_connection = 1 AND deleted_at IS NULL
		)
		UNION ALL SELECT 'external_personal_share' WHERE EXISTS (
			SELECT 1 FROM credential_org_grants WHERE credential_id = ?4 AND (org_id <> ?1 OR user_id <> ?2)
		)
		UNION ALL SELECT 'source_grant_subject_or_conflict' WHERE EXISTS (
			SELECT 1 FROM grants s WHERE s.org_id = ?5 AND s.resource_type = 'credential'
				AND s.resource_id = ?4 AND s.deleted_at IS NULL AND (
					(s.subject_type = 'org' OR s.subject_type = 'team' OR s.subject_type = 'profile')
					OR EXISTS (
						SELECT 1 FROM grants d WHERE d.org_id = ?1 AND d.resource_type = 'credential'
							AND d.resource_id = ?4 AND d.subject_type = s.subject_type
							AND d.subject_id = s.subject_id AND d.deleted_at IS NULL
					)
				)
		)
		`,
			`SELECT 'source_invite' AS reason WHERE EXISTS (
			SELECT 1 FROM invites WHERE org_id = ?5 AND resource_type = 'credential'
				AND resource_id = ?4 AND status = 'pending'
		)
		UNION ALL SELECT 'source_package_binding' WHERE EXISTS (
			SELECT 1 FROM credential_mappings WHERE org_id <> ?1
				AND EXISTS (SELECT 1 FROM json_each(credential_ids_json) WHERE value = ?4)
		)
		UNION ALL SELECT 'source_enablement_binding' WHERE EXISTS (
			SELECT 1 FROM enablements WHERE org_id <> ?1
				AND (paused_credential_id = ?4 OR instr(credential_mapping_json, json_quote(?4)) > 0
					OR instr(approval_json, json_quote(?4)) > 0)
		)
		UNION ALL SELECT 'pending_token_transfer' WHERE EXISTS (
			SELECT 1 FROM user_integrations WHERE pending_source_id = ?4
		)`,
		].map((sql) =>
			db
				.prepare(sql)
				.bind(row.app_owner_id, personId, row.app_slug, row.id, row.user_id),
		),
	)
	return results.flatMap((result) =>
		result.results.map((entry) => entry.reason),
	)
}

async function moveConnection(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	row: LegacyConnection
	newName: string
	personId: string
	audit: OrgAuditWriter
}) {
	const { row, newName, personId } = input
	const db = input.env.APP_DB
	const from = userIntegrationCredentialContext(
		ownerIdFromStored(row.user_id),
		row.name,
	)
	const to = userIntegrationCredentialContext(
		ownerIdFromStored(row.app_owner_id),
		newName,
	)
	const reseal = (kind: 'access' | 'refresh', ciphertext: string | null) =>
		ciphertext
			? resealOAuthCredential({
					env: input.env,
					kind,
					ciphertext,
					fromContext: from,
					toContext: to,
				})
			: null
	const [access, refresh] = await Promise.all([
		reseal('access', row.access_token_encrypted),
		reseal('refresh', row.refresh_token_encrypted),
	])
	const now = new Date().toISOString()
	const grantId = crypto.randomUUID()
	const guard = `EXISTS (
		SELECT 1 FROM user_integrations i JOIN org_memberships m ON m.org_id = i.app_owner_id
		WHERE i.id = ? AND i.user_id = ? AND i.name = ? AND i.app_owner_id = ?
			AND i.oauth_grant_version = ? AND i.deleted_at IS NULL AND i.deleting_at IS NULL
			AND i.access_token_encrypted IS ? AND i.refresh_token_encrypted IS ?
			AND (i.token_refresh_lease_expires_at IS NULL OR i.token_refresh_lease_expires_at <= ?)
			AND m.user_id = ? AND m.deleted_at IS NULL
	)`
	const guardBinds = [
		row.id,
		row.user_id,
		row.name,
		row.app_owner_id,
		row.oauth_grant_version,
		row.access_token_encrypted,
		row.refresh_token_encrypted,
		now,
		personId,
	]
	const bindGuarded = (sql: string, ...binds: Array<string | null>) =>
		db.prepare(sql.replace('/* guard */', guard)).bind(...binds, ...guardBinds)
	const permissionValues = pinnedConnectionManagePermissions
		.map(() => '(?)')
		.join(', ')
	const auditPlans = [row.user_id, row.app_owner_id].map((orgId) =>
		planOrgAuditOutbox(input.audit, {
			orgId,
			action: 'credential.pinned_connection_moved',
			resourceType: 'credential',
			resourceId: row.id,
			targetUserId: personId,
			details: {
				fromOrg: row.user_id,
				toOrg: row.app_owner_id,
				oldName: row.name,
				newName,
			},
		}),
	)
	const results = await db.batch([
		bindGuarded(
			`UPDATE grants SET org_id = ?, updated_at = ?
			WHERE org_id = ? AND resource_type = 'credential' AND resource_id = ? AND /* guard */`,
			row.app_owner_id,
			now,
			row.user_id,
			row.id,
		),
		bindGuarded(
			`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
			subject_id, created_by_user_id, created_at, updated_at, origin)
			SELECT ?, ?, 'credential', ?, 'user', ?, ?, ?, ?, 'created'
			WHERE NOT EXISTS (
				SELECT 1 FROM grants g WHERE g.org_id = ? AND g.resource_type = 'credential'
					AND g.resource_id = ? AND g.subject_type = 'user' AND g.subject_id = ?
			) AND /* guard */`,
			grantId,
			row.app_owner_id,
			row.id,
			personId,
			personId,
			now,
			now,
			row.app_owner_id,
			row.id,
			personId,
		),
		bindGuarded(
			`WITH permissions(permission) AS (VALUES ${permissionValues})
			INSERT INTO grant_permissions (grant_id, permission)
			SELECT g.id, p.permission FROM grants g CROSS JOIN permissions p
			WHERE g.org_id = ? AND g.resource_type = 'credential' AND g.resource_id = ?
				AND g.subject_type = 'user' AND g.subject_id = ? AND g.created_by_user_id = g.subject_id
				AND g.origin = 'created' AND g.deleted_at IS NULL
				AND (g.id = ? OR (
					g.expires_at IS NULL AND EXISTS (
						SELECT 1 FROM grant_permissions gp WHERE gp.grant_id = g.id AND gp.permission = 'integration:write'
					) AND NOT EXISTS (
						SELECT 1 FROM grant_permissions gp WHERE gp.grant_id = g.id AND gp.permission <> 'integration:write'
					)
				)) AND /* guard */
			ON CONFLICT DO NOTHING`,
			...pinnedConnectionManagePermissions,
			row.app_owner_id,
			row.id,
			personId,
			grantId,
		),
		bindGuarded(
			`DELETE FROM credential_org_grants
			WHERE credential_id = ? AND org_id = ? AND user_id = ? AND /* guard */`,
			row.id,
			row.app_owner_id,
			personId,
		),
		...[
			'credential_local_read_settings',
			'credential_raw_signing_settings',
		].map((table) =>
			bindGuarded(
				`UPDATE ${table} SET org_id = ?
				WHERE credential_id = ? AND org_id = ? AND /* guard */`,
				row.app_owner_id,
				row.id,
				row.user_id,
			),
		),
		bindGuarded(
			`UPDATE orgs SET access_epoch = access_epoch + 1, updated_at = ?
			WHERE id IN (?, ?) AND /* guard */`,
			now,
			row.user_id,
			row.app_owner_id,
		),
		bindGuarded(
			`UPDATE user_integrations SET user_id = ?, name = ?, connected_by_user_id = ?,
			member_connection = 1, access_token_encrypted = ?, refresh_token_encrypted = ?,
			token_refresh_lease_id = NULL, token_refresh_lease_expires_at = NULL,
			oauth_grant_version = oauth_grant_version + 1, updated_at = ?
			WHERE id = ? AND /* guard */`,
			row.app_owner_id,
			newName,
			personId,
			access,
			refresh,
			now,
			row.id,
		),
		...auditPlans.map((plan) =>
			orgAuditOutboxInsertStatement(db, plan, { onlyIfChanged: true }),
		),
	])
	if (!results.at(-1 - auditPlans.length)?.meta.changes) return false
	bumpUsableCredentialsGeneration(db)
	for (const plan of auditPlans) {
		await commitOrgAuditOutbox({ ...input.audit, appDb: db }, plan)
	}
	return true
}

export async function migratePinnedConnections(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	audit: OrgAuditWriter
	mode: 'dryRun' | 'apply'
	afterId?: string | undefined
	limit: number
	rename?: Readonly<Record<string, string>> | undefined
}) {
	const db = input.env.APP_DB
	const page = await db
		.prepare(
			`SELECT i.id, i.user_id, i.name, i.app_owner_id, i.app_slug, i.oauth_grant_version,
			CASE WHEN ?3 THEN i.access_token_encrypted END AS access_token_encrypted,
			CASE WHEN ?3 THEN i.refresh_token_encrypted END AS refresh_token_encrypted,
			COALESCE(i.connected_by_user_id,
			(SELECT c.created_by FROM credentials c WHERE c.id = i.id AND c.org_id = i.user_id),
			(SELECT MIN(u.stable_user_id) FROM users u WHERE u.deleted_at IS NULL
				AND COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id) = i.user_id
				HAVING COUNT(*) = 1)) AS creator_id
		FROM user_integrations i
		WHERE i.app_owner_id <> i.user_id AND i.app_slug IS NOT NULL
			AND i.deleted_at IS NULL AND i.id > ?1
		ORDER BY i.id LIMIT ?2`,
		)
		.bind(input.afterId ?? '', input.limit + 1, input.mode === 'apply' ? 1 : 0)
		.all<LegacyConnection>()
	const entries = []
	const reservedNames = new Set<string>()
	for (const row of page.results.slice(0, input.limit)) {
		const summary = {
			credentialId: row.id,
			fromOrg: row.user_id,
			toOrg: row.app_owner_id,
			oldName: row.name,
		}
		const newName = await chooseName(
			db,
			row,
			input.rename?.[row.id],
			reservedNames,
		)
		const reasons = row.creator_id
			? await findMoveBlockers(db, row, row.creator_id)
			: ['missing_creator']
		const nameReferences =
			newName && newName !== row.name
				? await scanPinnedConnectionNameReferences(db, row.name)
				: []
		if (!newName) reasons.push('destination_name_unavailable')
		if (nameReferences.length) reasons.push('by_name_reference')
		if (!newName || !row.creator_id || reasons.length) {
			entries.push({
				...summary,
				newName,
				status: 'blocked' as const,
				reasons,
				nameReferences,
			})
			continue
		}
		reservedNames.add(`${row.app_owner_id}/${newName}`)
		const status: 'planned' | 'moved' | 'blocked' =
			input.mode === 'dryRun'
				? 'planned'
				: (await moveConnection({
							env: input.env,
							row,
							newName,
							personId: row.creator_id,
							audit: input.audit,
					  }))
					? 'moved'
					: 'blocked'
		if (status === 'blocked')
			reasons.push('connection_changed_or_refresh_active')
		entries.push({ ...summary, newName, status, reasons, nameReferences })
	}
	return {
		entries,
		nextCursor:
			page.results.length > input.limit
				? (entries.at(-1)?.credentialId ?? null)
				: null,
	}
}
