import { sha256Hex } from '@kody-internal/shared/sha256.ts'

/**
 * Only the sealed session can supply the owner, provider and account. Keep
 * those and all credentials out of the one-hour redemption ledger.
 */
export async function deviceCompletionKey(userId: string, sessionId: string) {
	return 'device:' + (await sha256Hex(JSON.stringify([userId, sessionId])))
}

const accessOnly = 'device-access'
const withRefresh = 'device-refresh'

// The receipt and the pending notification commit with the encrypted token.
// A duplicate key rolls back the entire batch. An opaque event ID lets a
// retry reuse the same per-package idempotency keys after an interrupted send.
export function deviceCompletionStatement(
	db: D1Database,
	key: string,
	refreshTokenSaved: boolean,
	connection: { userId: string; name: string },
) {
	const now = Date.now()
	const result = refreshTokenSaved ? withRefresh : accessOnly
	return db
		.prepare(
			`INSERT INTO oauth_authorization_code_claims
		 (code_hash,claim_id,state,expires_at,created_at)
		 SELECT ?,? || (SELECT id FROM user_integrations WHERE user_id=? AND name=?),
		 'consumed',?,? WHERE changes() > 0`,
		)
		.bind(
			key,
			`${result}:${crypto.randomUUID()}:0:`,
			connection.userId,
			connection.name,
			new Date(now + 60 * 60 * 1000).toISOString(),
			new Date(now).toISOString(),
		)
}

export type DeviceNotification = {
	eventId: string
	occurredAt: string
	credentialId: string
}

type Completion = {
	refreshTokenSaved: boolean
	notification?: DeviceNotification & { leaseUntil: number }
}

export async function readDeviceCompletion(
	db: D1Database,
	key: string,
): Promise<Completion | null> {
	const claim = await db
		.prepare(
			`SELECT claim_id, created_at FROM oauth_authorization_code_claims
		 WHERE code_hash=? AND state='consumed' AND expires_at>?`,
		)
		.bind(key, new Date().toISOString())
		.first<{ claim_id: string; created_at: string }>()
	if (!claim) return null
	// Completed receipts, including those from before notification recovery.
	if (claim.claim_id === accessOnly || claim.claim_id === withRefresh)
		return { refreshTokenSaved: claim.claim_id === withRefresh }
	// A present but unreadable marker cannot safely be treated as a missing commit.
	const [result, eventId, lease, ...identity] = claim.claim_id.split(':')
	const credentialId = identity.join(':')
	if (
		(result !== accessOnly && result !== withRefresh) ||
		!eventId ||
		!credentialId ||
		!lease ||
		!Number.isSafeInteger(Number(lease)) ||
		String(Number(lease)) !== lease ||
		Number(lease) < 0
	)
		throw new Error('Invalid device completion marker.')
	const refreshTokenSaved = result === withRefresh
	return {
		refreshTokenSaved,
		notification: {
			eventId,
			credentialId,
			occurredAt: claim.created_at,
			leaseUntil: Number(lease),
		},
	}
}

/**
 * Recover a committed grant without publishing twice for concurrent polls.
 * A stopped worker leaves a short lease. A later poll retries with the same
 * event ID and occurrence time. Only the current lease may finish the receipt.
 */
export async function deliverDeviceNotification(
	db: D1Database,
	key: string,
	completion: Completion,
	deliver: (event: DeviceNotification) => Promise<void>,
) {
	const pending = completion.notification
	if (!pending) return true
	const { leaseUntil, ...event } = pending
	const result = completion.refreshTokenSaved ? withRefresh : accessOnly
	const swap = async (before: string, after: string) => {
		const updated = await db
			.prepare(`UPDATE oauth_authorization_code_claims SET claim_id=?
			WHERE code_hash=? AND state='consumed' AND claim_id=? AND expires_at>?`)
			.bind(after, key, before, new Date().toISOString())
			.run()
		return updated.meta.changes === 1
	}
	const now = Date.now()
	const marker = (until: number) =>
		`${result}:${event.eventId}:${until}:${event.credentialId}`
	const claimed = marker(now + 30_000)
	if (leaseUntil > now || !(await swap(marker(leaseUntil), claimed))) {
		// Another poll may already have finished while this one read the marker.
		const latest = await readDeviceCompletion(db, key)
		return latest !== null && !latest.notification
	}
	try {
		await deliver(event)
	} catch (error) {
		await swap(claimed, marker(0))
		throw error
	}
	return swap(claimed, result)
}
