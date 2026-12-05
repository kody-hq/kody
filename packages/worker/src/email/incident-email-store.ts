import { liveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	incidentEmailEligibleUser,
	incidentEmailUnsuppressed,
} from './incident-audience-evidence.ts'

export type IncidentAudience = {
	id: string
	incident_key: string
	window_start: string
	window_end: string
	mode: 'affected' | 'all_active_users'
	self_user_id: number | null
	expires_at: string
}

export async function saveIncidentAudience(
	db: D1Database,
	audience: IncidentAudience,
	recipients: { ids: Set<number> } | { activeSince: string },
) {
	const selection = `FROM users u
		WHERE ${liveDeletedAtSql('u')} AND ${incidentEmailEligibleUser}
		AND ${'ids' in recipients ? 'u.id IN (SELECT value FROM json_each(?))' : "(? = '' OR u.last_active_at >= ?)"}`
	const bindings =
		'ids' in recipients
			? [JSON.stringify([...recipients.ids])]
			: [recipients.activeSince, recipients.activeSince]
	const [, inserted, suppressed] = await db.batch<{ count: number }>([
		db
			.prepare(`INSERT INTO incident_email_audiences
			(id, incident_key, mode, window_start, window_end, self_user_id, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`)
			.bind(
				audience.id,
				audience.incident_key,
				audience.mode,
				audience.window_start,
				audience.window_end,
				audience.self_user_id,
				audience.expires_at,
			),
		db
			.prepare(`INSERT INTO incident_email_audience_recipients (audience_id, user_id)
			SELECT ?, u.id ${selection} AND ${incidentEmailUnsuppressed}`)
			.bind(audience.id, ...bindings),
		db
			.prepare(
				`SELECT count(*) AS count ${selection} AND NOT (${incidentEmailUnsuppressed})`,
			)
			.bind(...bindings),
	])
	return {
		totalRecipients: inserted!.meta.changes ?? 0,
		suppressedCount: suppressed!.results[0]?.count ?? 0,
	}
}

const recipientRows = `FROM incident_email_audience_recipients r
	JOIN users u ON u.id = r.user_id
	LEFT JOIN incident_email_deliveries d ON d.incident_key = ? AND d.user_id = r.user_id
	WHERE r.audience_id = ?`
const selectable = `${liveDeletedAtSql('u')} AND ${incidentEmailEligibleUser} AND ${incidentEmailUnsuppressed}
	AND (d.status IS NULL OR d.status = 'failed')`

export async function countIncidentRecipients(
	db: D1Database,
	audience: IncidentAudience,
) {
	const counts = await db
		.prepare(`SELECT
		count(*) AS totalRecipients,
		count(CASE WHEN d.status = 'sent' THEN 1 END) AS alreadySentCount,
		count(CASE WHEN d.status IN ('pending', 'unknown') THEN 1 END) AS inFlightOrUnknownCount,
		count(CASE WHEN ${selectable} THEN 1 END) AS remainingCount
		${recipientRows}`)
		.bind(audience.incident_key, audience.id)
		.first<{
			totalRecipients: number
			alreadySentCount: number
			inFlightOrUnknownCount: number
			remainingCount: number
		}>()
	if (!counts) throw new Error('Incident email counts are unavailable.')
	return counts
}

export async function listIncidentCandidates(
	db: D1Database,
	audience: IncidentAudience,
	limit: number,
) {
	const { results } = await db
		.prepare(`SELECT r.user_id
		${recipientRows} AND ${selectable}
		ORDER BY (d.status IS NULL) DESC, d.updated_at ASC, r.user_id ASC LIMIT ?`)
		.bind(audience.incident_key, audience.id, limit)
		.all<{ user_id: number }>()
	return results
}

export async function claimIncidentDelivery(
	db: D1Database,
	audience: IncidentAudience,
	userId: number,
	email: string,
) {
	const now = new Date().toISOString()
	return db
		.prepare(`INSERT INTO incident_email_deliveries (incident_key, user_id, status, updated_at)
		SELECT a.incident_key, u.id, 'pending', ?
		FROM incident_email_audiences a
		JOIN incident_email_audience_recipients r ON r.audience_id = a.id
		JOIN users u ON u.id = r.user_id
		WHERE a.id = ? AND r.user_id = ? AND a.expires_at > ? AND u.email = ?
			AND ${liveDeletedAtSql('u')} AND ${incidentEmailEligibleUser} AND ${incidentEmailUnsuppressed}
		ON CONFLICT (incident_key, user_id) DO UPDATE SET
			status = 'pending', updated_at = excluded.updated_at
		WHERE incident_email_deliveries.status = 'failed'
		RETURNING user_id`)
		.bind(now, audience.id, userId, now, email)
		.first<{ user_id: number }>()
}

export function readIncidentRecipient(db: D1Database, userId: number) {
	return db
		.prepare(`SELECT u.email FROM users u WHERE u.id = ?
		AND ${liveDeletedAtSql('u')} AND ${incidentEmailEligibleUser} AND ${incidentEmailUnsuppressed}`)
		.bind(userId)
		.first<{ email: string }>()
}

export async function finishIncidentDelivery(
	db: D1Database,
	incidentKey: string,
	userId: number,
	status: 'sent' | 'failed' | 'unknown',
) {
	await db
		.prepare(`UPDATE incident_email_deliveries SET status = ?, updated_at = ?
		WHERE incident_key = ? AND user_id = ? AND status = 'pending'`)
		.bind(status, new Date().toISOString(), incidentKey, userId)
		.run()
}
