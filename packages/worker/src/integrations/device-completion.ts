import { sha256Hex } from '@kody-internal/shared/sha256.ts'

/**
 * The D1 redemption ledger also records consumed device authorizations. Its
 * ordinary authorization codes have unprefixed SHA-256 keys. Keep this domain
 * separate and store no raw session ID, token or account metadata. Only a
 * matching sealed session can reconstruct a receipt from the outcome bit.
 */
export async function deviceCompletionKey(userId: string, sessionId: string) {
	return 'device:' + (await sha256Hex(JSON.stringify([userId, sessionId])))
}

const accessOnly = 'device-access'
const withRefresh = 'device-refresh'

// Last statement in the same D1 batch as the token. Only the actual writer
// may claim success. A duplicate claim rolls back the entire batch.
export function deviceCompletionStatement(
	db: D1Database,
	key: string,
	refreshTokenSaved: boolean,
) {
	const now = Date.now()
	return db
		.prepare(
			`INSERT INTO oauth_authorization_code_claims
		 (code_hash,claim_id,state,expires_at,created_at)
		 SELECT ?,?,'consumed',?,? WHERE changes() > 0`,
		)
		.bind(
			key,
			refreshTokenSaved ? withRefresh : accessOnly,
			// Cover the 30-minute device lifetime and delayed KV receipts.
			new Date(now + 60 * 60 * 1000).toISOString(),
			new Date(now).toISOString(),
		)
}

export async function readDeviceCompletion(db: D1Database, key: string) {
	const claim = await db
		.prepare(
			`SELECT claim_id FROM oauth_authorization_code_claims
		 WHERE code_hash=? AND state='consumed' AND expires_at>?`,
		)
		.bind(key, new Date().toISOString())
		.first<{ claim_id: string }>()
	if (claim?.claim_id !== accessOnly && claim?.claim_id !== withRefresh)
		return null
	return { refreshTokenSaved: claim.claim_id === withRefresh }
}
