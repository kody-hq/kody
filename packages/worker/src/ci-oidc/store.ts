import type { TrustCondition } from './conditions.ts'

/** D1 rows for CI OIDC issuers, profile trust rules, and burned JWT ids. */

export type OidcIssuerRow = {
	id: string
	org_id: string
	issuer_url: string
	label: string
	preset: string | null
	pinned_key_thumbprints_json: string | null
	seen_key_thumbprints_json: string | null
	created_by_user_id: string
	created_at: string
	updated_at: string
}

export type TrustRuleRow = {
	id: string
	org_id: string
	profile_id: string
	issuer_ref: string
	description: string
	conditions_json: string
	token_lifetime_seconds: number
	scopes_json: string
	created_by_user_id: string
	created_by_profile_id: string | null
	created_at: string
	updated_at: string
	last_used_at: string | null
}

const issuerColumns = `id, org_id, issuer_url, label, preset,
	pinned_key_thumbprints_json, seen_key_thumbprints_json, created_by_user_id,
	created_at, updated_at`

const ruleColumns = `id, org_id, profile_id, issuer_ref, description,
	conditions_json, token_lifetime_seconds, scopes_json, created_by_user_id,
	created_by_profile_id, created_at, updated_at, last_used_at`

export function parseStringList(json: string | null): Array<string> | null {
	if (json === null) return null
	try {
		const value: unknown = JSON.parse(json)
		return Array.isArray(value)
			? value.filter((item): item is string => typeof item === 'string')
			: null
	} catch {
		return null
	}
}

export function parseConditions(json: string): Array<TrustCondition> {
	try {
		const value: unknown = JSON.parse(json)
		return Array.isArray(value) ? (value as Array<TrustCondition>) : []
	} catch {
		return []
	}
}

export async function listOrgIssuerRows(db: D1Database, orgId: string) {
	const result = await db
		.prepare(
			`SELECT ${issuerColumns} FROM oidc_issuers WHERE org_id = ? ORDER BY created_at, id`,
		)
		.bind(orgId)
		.all<OidcIssuerRow>()
	return result.results
}

export async function getOrgIssuerRow(
	db: D1Database,
	input: { orgId: string; issuerId: string },
) {
	return await db
		.prepare(
			`SELECT ${issuerColumns} FROM oidc_issuers WHERE org_id = ? AND id = ?`,
		)
		.bind(input.orgId, input.issuerId)
		.first<OidcIssuerRow>()
}

export async function insertIssuerRow(db: D1Database, row: OidcIssuerRow) {
	await db
		.prepare(
			`INSERT INTO oidc_issuers (${issuerColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			row.id,
			row.org_id,
			row.issuer_url,
			row.label,
			row.preset,
			row.pinned_key_thumbprints_json,
			row.seen_key_thumbprints_json,
			row.created_by_user_id,
			row.created_at,
			row.updated_at,
		)
		.run()
}

export async function updateIssuerRow(
	db: D1Database,
	input: {
		orgId: string
		issuerId: string
		label: string
		pinnedKeyThumbprintsJson: string | null
		now: string
	},
) {
	await db
		.prepare(
			`UPDATE oidc_issuers SET label = ?, pinned_key_thumbprints_json = ?, updated_at = ?
			 WHERE org_id = ? AND id = ?`,
		)
		.bind(
			input.label,
			input.pinnedKeyThumbprintsJson,
			input.now,
			input.orgId,
			input.issuerId,
		)
		.run()
}

/**
 * Swap the seen key set only if it still holds `previousJson`, so concurrent
 * exchanges alert on one key change once.
 */
export async function replaceSeenIssuerKeys(
	db: D1Database,
	input: {
		orgId: string
		issuerId: string
		previousJson: string | null
		nextJson: string
		now: string
	},
) {
	const result = await db
		.prepare(
			`UPDATE oidc_issuers SET seen_key_thumbprints_json = ?, updated_at = ?
			 WHERE org_id = ? AND id = ? AND seen_key_thumbprints_json IS ?`,
		)
		.bind(
			input.nextJson,
			input.now,
			input.orgId,
			input.issuerId,
			input.previousJson,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function deleteIssuerRow(
	db: D1Database,
	input: { orgId: string; issuerId: string },
) {
	await db
		.prepare(`DELETE FROM oidc_issuers WHERE org_id = ? AND id = ?`)
		.bind(input.orgId, input.issuerId)
		.run()
}

export async function countRulesForIssuer(
	db: D1Database,
	input: { orgId: string; issuerRef: string },
) {
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM profile_oidc_trust_rules WHERE org_id = ? AND issuer_ref = ?`,
		)
		.bind(input.orgId, input.issuerRef)
		.first<{ count: number }>()
	return row?.count ?? 0
}

export async function listProfileRuleRows(
	db: D1Database,
	input: { orgId: string; profileId: string },
) {
	const result = await db
		.prepare(
			`SELECT ${ruleColumns} FROM profile_oidc_trust_rules
			 WHERE org_id = ? AND profile_id = ? ORDER BY created_at, id`,
		)
		.bind(input.orgId, input.profileId)
		.all<TrustRuleRow>()
	return result.results
}

export async function getRuleRow(
	db: D1Database,
	input: { orgId: string; ruleId: string },
) {
	return await db
		.prepare(
			`SELECT ${ruleColumns} FROM profile_oidc_trust_rules WHERE org_id = ? AND id = ?`,
		)
		.bind(input.orgId, input.ruleId)
		.first<TrustRuleRow>()
}

export async function insertRuleRow(db: D1Database, row: TrustRuleRow) {
	await db
		.prepare(
			`INSERT INTO profile_oidc_trust_rules (${ruleColumns})
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			row.id,
			row.org_id,
			row.profile_id,
			row.issuer_ref,
			row.description,
			row.conditions_json,
			row.token_lifetime_seconds,
			row.scopes_json,
			row.created_by_user_id,
			row.created_by_profile_id,
			row.created_at,
			row.updated_at,
			row.last_used_at,
		)
		.run()
}

export async function updateRuleRow(db: D1Database, row: TrustRuleRow) {
	await db
		.prepare(
			`UPDATE profile_oidc_trust_rules
			 SET issuer_ref = ?, description = ?, conditions_json = ?,
			     token_lifetime_seconds = ?, scopes_json = ?, updated_at = ?
			 WHERE org_id = ? AND id = ?`,
		)
		.bind(
			row.issuer_ref,
			row.description,
			row.conditions_json,
			row.token_lifetime_seconds,
			row.scopes_json,
			row.updated_at,
			row.org_id,
			row.id,
		)
		.run()
}

export async function deleteRuleRow(
	db: D1Database,
	input: { orgId: string; ruleId: string },
) {
	await db
		.prepare(`DELETE FROM profile_oidc_trust_rules WHERE org_id = ? AND id = ?`)
		.bind(input.orgId, input.ruleId)
		.run()
}

export async function markRuleUsed(
	db: D1Database,
	input: { orgId: string; ruleId: string; now: string },
) {
	await db
		.prepare(
			`UPDATE profile_oidc_trust_rules SET last_used_at = ? WHERE org_id = ? AND id = ?`,
		)
		.bind(input.now, input.orgId, input.ruleId)
		.run()
}

/** False when this issuer already saw the JWT id: a replay. */
export async function burnJti(
	db: D1Database,
	input: { issuerUrl: string; jti: string; orgId: string; expiresAt: string },
) {
	const result = await db
		.prepare(
			`INSERT INTO oidc_exchange_jtis (issuer_url, jti, org_id, expires_at)
			 VALUES (?, ?, ?, ?) ON CONFLICT (issuer_url, jti) DO NOTHING`,
		)
		.bind(input.issuerUrl, input.jti, input.orgId, input.expiresAt)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Drop burned JWT ids whose tokens can no longer be presented. */
export async function purgeExpiredJtis(db: D1Database, input: { now: Date }) {
	const result = await db
		.prepare(`DELETE FROM oidc_exchange_jtis WHERE expires_at < ?`)
		.bind(input.now.toISOString())
		.run()
	return result.meta.changes ?? 0
}
