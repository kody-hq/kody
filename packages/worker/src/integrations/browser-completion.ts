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

// The audit and receipt commit together. Retain only the reminder bit in
// the label, never the audit id, provider response or account details.
export async function browserCompletionStatement(
	db: D1Database,
	input: BrowserSubmission,
	warningOutboxId?: string,
) {
	const now = Date.now()
	return db
		.prepare(`INSERT INTO oauth_authorization_code_claims
		 (code_hash, claim_id, state, expires_at, created_at)
		 SELECT ?, CASE WHEN EXISTS (SELECT 1 FROM org_audit_outbox WHERE id = ?)
		 THEN 'browser-saved-review' ELSE 'browser-saved' END, 'consumed', ?, ? WHERE changes() > 0`)
		.bind(
			await receiptKey(input),
			warningOutboxId ?? null,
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
			.prepare(`SELECT claim_id FROM oauth_authorization_code_claims
		 WHERE code_hash = ? AND claim_id IN ('browser-saved','browser-saved-review') AND state = 'consumed'
		   AND expires_at > ?`)
			.bind(await receiptKey(input), new Date().toISOString())
			.first<{ claim_id: string }>()
		return {
			saved: row !== null,
			reviewPreviousGrant: row?.claim_id === 'browser-saved-review',
		}
	})
}
