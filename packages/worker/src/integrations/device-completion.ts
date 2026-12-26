import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { z } from 'zod'
import { parseJsonText } from '#worker/outbound/typed-failure.ts'

/** Only a sealed session can authorize a caller to read a completion. */
export async function deviceCompletionKey(userId: string, sessionId: string) {
	return 'device:' + (await sha256Hex(JSON.stringify([userId, sessionId])))
}

const accessOnly = 'device-access'
const withRefresh = 'device-refresh'
const pendingNotification = z.object({
	result: z.enum([accessOnly, withRefresh]),
	eventId: z.string().min(1),
	credentialId: z.string().min(1),
	binding: z.string().length(64),
	leaseUntil: z.number().int().nonnegative(),
})

export type DeviceGrantIdentity = {
	user_id: string
	name: string
	app_slug: string | null
	platform_app_slug: string | null
	oauth_grant_version: number
	scopes_json: string
}

// A scheduled retry must recognize a superseded grant without storing any
// session, account name, provider, permission list or token in the ledger.
export function deviceGrantBinding(row: DeviceGrantIdentity) {
	return sha256Hex(
		JSON.stringify([
			row.user_id,
			row.name,
			row.app_slug,
			row.platform_app_slug,
			row.oauth_grant_version,
			row.scopes_json,
		]),
	)
}

// The receipt and notification commit with the encrypted grant. The
// connection insert trigger has assigned its opaque ID by this point.
export async function deviceCompletionStatement(
	db: D1Database,
	key: string,
	refreshTokenSaved: boolean,
	connection: DeviceGrantIdentity,
) {
	const now = Date.now()
	const marker = JSON.stringify({
		result: refreshTokenSaved ? withRefresh : accessOnly,
		eventId: crypto.randomUUID(),
		binding: await deviceGrantBinding(connection),
		leaseUntil: 0,
	})
	return db
		.prepare(
			`INSERT INTO oauth_authorization_code_claims
		 (code_hash,claim_id,state,expires_at,created_at)
		 SELECT ?,json_set(?, '$.credentialId',
		   (SELECT id FROM user_integrations WHERE user_id=? AND name=?)),
		 'consumed',?,? WHERE changes() > 0`,
		)
		.bind(
			key,
			marker,
			connection.user_id,
			connection.name,
			new Date(now + 60 * 60 * 1000).toISOString(),
			new Date(now).toISOString(),
		)
}

export type DeviceNotification = {
	eventId: string
	occurredAt: string
	credentialId: string
	binding: string
}

type Completion = {
	refreshTokenSaved: boolean
	notification?: DeviceNotification & { leaseUntil: number; claimId: string }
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
	if (claim.claim_id === accessOnly || claim.claim_id === withRefresh)
		return { refreshTokenSaved: claim.claim_id === withRefresh }
	// An unreadable marker must never authorize a second credential write.
	const raw = parseJsonText(claim.claim_id)
	const marker = pendingNotification.safeParse(
		raw.kind === 'ok' ? raw.value : null,
	)
	if (!marker.success) throw new Error('Invalid device completion record.')
	const { result, ...notification } = marker.data
	return {
		refreshTokenSaved: result === withRefresh,
		notification: {
			...notification,
			occurredAt: claim.created_at,
			claimId: claim.claim_id,
		},
	}
}

/** Bound the work per OAuth maintenance tick. Untried rows go first. */
export async function pendingDeviceNotifications(db: D1Database) {
	const now = Date.now()
	const rows = await db
		.prepare(
			`SELECT code_hash, CASE WHEN json_valid(claim_id)
			THEN json_extract(claim_id,'$.leaseUntil') END AS due
		FROM oauth_authorization_code_claims
		WHERE code_hash GLOB 'device:*' AND state='consumed'
			AND expires_at>? AND due <= ?
		ORDER BY due, created_at LIMIT 10`,
		)
		.bind(new Date(now).toISOString(), now)
		.all<{ code_hash: string }>()
	return rows.results.map((row) => row.code_hash)
}

/** Only the current lease holder may acknowledge the event. */
export async function deliverDeviceNotification(
	db: D1Database,
	key: string,
	completion: Completion,
	deliver: (event: DeviceNotification) => Promise<void>,
) {
	const pending = completion.notification
	if (!pending) return true
	const { leaseUntil, claimId, ...event } = pending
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
		JSON.stringify({
			result,
			eventId: event.eventId,
			binding: event.binding,
			leaseUntil: until,
			credentialId: event.credentialId,
		})
	const claimed = marker(now + 30_000)
	if (leaseUntil > now || !(await swap(claimId, claimed))) {
		const latest = await readDeviceCompletion(db, key)
		return latest !== null && !latest.notification
	}
	try {
		await deliver(event)
	} catch (error) {
		// Ready for another poll, behind events that have never been tried.
		await swap(claimed, marker(Date.now()))
		throw error
	}
	return swap(claimed, result)
}
