export type BrowserPushSubscriptionRow = {
	id: string
	user_id: string
	endpoint: string
	p256dh: string
	auth: string
	label: string
	enabled: number
	created_at: string
	updated_at: string
	last_used_at: string | null
}

export type BrowserPushDevice = {
	id: string
	label: string
	enabled: boolean
	endpoint: string
	createdAt: string
	lastUsedAt: string | null
}

function toDevice(row: BrowserPushSubscriptionRow): BrowserPushDevice {
	return {
		id: row.id,
		label: row.label,
		enabled: row.enabled === 1,
		endpoint: row.endpoint,
		createdAt: row.created_at,
		lastUsedAt: row.last_used_at,
	}
}

const pushServiceHostPattern =
	/(^|\.)(googleapis\.com|mozilla\.com|mozaws\.net|push\.apple\.com|notify\.windows\.com)$/

/** Only real push services, so a forged endpoint cannot make Kody fetch arbitrary URLs. */
export function isAllowedPushEndpoint(endpoint: string): boolean {
	try {
		const url = new URL(endpoint)
		return (
			url.protocol === 'https:' && pushServiceHostPattern.test(url.hostname)
		)
	} catch {
		return false
	}
}

/**
 * Saves this browser's subscription for the signed-in person. A browser that
 * signs in to another account moves its subscription to that account.
 */
export async function saveBrowserPushSubscription(
	db: D1Database,
	input: {
		userId: string
		endpoint: string
		p256dh: string
		auth: string
		label: string
		enabled?: boolean
		now?: Date
	},
): Promise<BrowserPushDevice> {
	const enabled = input.enabled === false ? 0 : 1
	const now = (input.now ?? new Date()).toISOString()
	const row = await db
		.prepare(
			`INSERT INTO browser_push_subscriptions
				(id, user_id, endpoint, p256dh, auth, label, enabled, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (endpoint) DO UPDATE SET
				user_id = excluded.user_id,
				p256dh = excluded.p256dh,
				auth = excluded.auth,
				label = excluded.label,
				enabled = excluded.enabled,
				updated_at = excluded.updated_at
			 RETURNING *`,
		)
		.bind(
			crypto.randomUUID(),
			input.userId,
			input.endpoint,
			input.p256dh,
			input.auth,
			input.label.slice(0, 120),
			enabled,
			now,
			now,
		)
		.first<BrowserPushSubscriptionRow>()
	if (!row) throw new Error('Browser push subscription was not saved.')
	return toDevice(row)
}

export async function listBrowserPushDevices(
	db: D1Database,
	userId: string,
): Promise<Array<BrowserPushDevice>> {
	const rows = await db
		.prepare(
			`SELECT * FROM browser_push_subscriptions WHERE user_id = ? ORDER BY created_at`,
		)
		.bind(userId)
		.all<BrowserPushSubscriptionRow>()
	return rows.results.map(toDevice)
}

export async function setBrowserPushDeviceEnabled(
	db: D1Database,
	input: { userId: string; id: string; enabled: boolean; now?: Date },
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE browser_push_subscriptions SET enabled = ?, updated_at = ?
			 WHERE id = ? AND user_id = ?`,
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

export async function removeBrowserPushDevice(
	db: D1Database,
	input: { userId: string; id: string },
): Promise<boolean> {
	const result = await db
		.prepare(
			`DELETE FROM browser_push_subscriptions WHERE id = ? AND user_id = ?`,
		)
		.bind(input.id, input.userId)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function loadEnabledBrowserPushSubscriptions(
	db: D1Database,
	userId: string,
): Promise<Array<BrowserPushSubscriptionRow>> {
	const rows = await db
		.prepare(
			`SELECT * FROM browser_push_subscriptions WHERE user_id = ? AND enabled = 1`,
		)
		.bind(userId)
		.all<BrowserPushSubscriptionRow>()
	return rows.results
}
