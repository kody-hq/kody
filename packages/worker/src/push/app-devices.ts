import type { AppPushRegistration } from '#universal/app-push.ts'

export type AppPushDeviceRow = {
	id: string
	person_id: string
	app: string
	platform: 'ios' | 'android'
	environment: 'production' | 'sandbox'
	token: string
	label: string
	enabled: number
	created_at: string
	updated_at: string
	last_used_at: string | null
}

export type AppPushDevice = {
	id: string
	platform: 'ios' | 'android'
	label: string
	enabled: boolean
	createdAt: string
	lastUsedAt: string | null
}

function toDevice(row: AppPushDeviceRow): AppPushDevice {
	return {
		id: row.id,
		platform: row.platform,
		label: row.label,
		enabled: row.enabled === 1,
		createdAt: row.created_at,
		lastUsedAt: row.last_used_at,
	}
}

/**
 * Saves this phone for the signed-in person. The app registers on every
 * launch, so a repeat keeps the device switch the person set. A phone that
 * signs in to another account moves to that account, switched on.
 */
export async function saveAppPushDevice(
	db: D1Database,
	input: AppPushRegistration & { userId: string; now?: Date },
): Promise<AppPushDevice> {
	const now = (input.now ?? new Date()).toISOString()
	const row = await db
		.prepare(
			`INSERT INTO app_push_devices
				(id, person_id, app, platform, environment, token, label, enabled, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
			 ON CONFLICT (token) DO UPDATE SET
				enabled = CASE WHEN person_id = excluded.person_id THEN enabled ELSE 1 END,
				created_at = CASE WHEN person_id = excluded.person_id THEN created_at ELSE excluded.created_at END,
				last_used_at = CASE WHEN person_id = excluded.person_id THEN last_used_at ELSE NULL END,
				person_id = excluded.person_id,
				app = excluded.app,
				platform = excluded.platform,
				environment = excluded.environment,
				label = excluded.label,
				updated_at = excluded.updated_at
			 RETURNING *`,
		)
		.bind(
			crypto.randomUUID(),
			input.userId,
			input.app,
			input.platform,
			input.environment,
			input.token,
			input.label.slice(0, 120),
			now,
			now,
		)
		.first<AppPushDeviceRow>()
	if (!row) throw new Error('This phone was not saved for notifications.')
	return toDevice(row)
}

export async function listAppPushDevices(
	db: D1Database,
	userId: string,
): Promise<Array<AppPushDevice>> {
	const rows = await db
		.prepare(
			`SELECT * FROM app_push_devices WHERE person_id = ? ORDER BY created_at`,
		)
		.bind(userId)
		.all<AppPushDeviceRow>()
	return rows.results.map(toDevice)
}

export async function setAppPushDeviceEnabled(
	db: D1Database,
	input: { userId: string; id: string; enabled: boolean; now?: Date },
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE app_push_devices SET enabled = ?, updated_at = ?
			 WHERE id = ? AND person_id = ?`,
		)
		.bind(
			input.enabled ? 1 : 0,
			(input.now ?? new Date()).toISOString(),
			input.id,
			input.userId,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Forgets a phone by its push token. A signed-out app calls this without a
 * session, so holding the token is the proof: only the phone and its push
 * service know it, and the worst it can do is stop that phone's alerts.
 */
export async function forgetAppPushToken(
	db: D1Database,
	token: string,
): Promise<void> {
	await db
		.prepare(`DELETE FROM app_push_devices WHERE token = ?`)
		.bind(token)
		.run()
}

export async function loadEnabledAppPushDevices(
	db: D1Database,
	userId: string,
): Promise<Array<AppPushDeviceRow>> {
	const rows = await db
		.prepare(
			`SELECT * FROM app_push_devices WHERE person_id = ? AND enabled = 1`,
		)
		.bind(userId)
		.all<AppPushDeviceRow>()
	return rows.results
}
