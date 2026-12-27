import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'

/** A receipt confirms this submission once saved. It grants no access to the connection. */
export type BrowserSubmission = {
	orgId: string
	actorId: string
	name: string
	platformAppSlug: string
	attemptId: string
}

async function receiptKey(input: BrowserSubmission) {
	const { orgId, actorId, name, platformAppSlug, attemptId } = input
	return (
		'browser-connect:' +
		(await sha256Hex(
			JSON.stringify([orgId, actorId, name, platformAppSlug, attemptId]),
		))
	)
}

// Use the existing expiring claim ledger. Only a digest, a constant label and
// timestamps are stored. A skipped credential write cannot leave a receipt.
export async function browserCompletionStatement(
	db: D1Database,
	input: BrowserSubmission,
) {
	const now = Date.now()
	return db
		.prepare(`INSERT INTO oauth_authorization_code_claims
		 (code_hash, claim_id, state, expires_at, created_at)
		 SELECT ?, 'browser-saved', 'consumed', ?, ? WHERE changes() > 0`)
		.bind(
			await receiptKey(input),
			new Date(now + 60 * 60 * 1000).toISOString(),
			new Date(now).toISOString(),
		)
}

export function readBrowserCompletion(
	db: D1Database,
	input: BrowserSubmission,
) {
	return runOnD1Primary(async () => {
		const row = await db
			.prepare(`SELECT 1 AS saved FROM oauth_authorization_code_claims
		 WHERE code_hash = ? AND claim_id = 'browser-saved' AND state = 'consumed'
		   AND expires_at > ?`)
			.bind(await receiptKey(input), new Date().toISOString())
			.first<{ saved: number }>()
		return row?.saved === 1
	})
}
