import {
	isOptionalNotificationCell,
	notificationCategories,
	notificationCellDefault,
	notificationChannels,
	optionalCategoryCells,
	type NotificationCategoryId,
	type NotificationCellDefault,
	type NotificationChannel,
	type NotificationKind,
} from '#universal/notification-catalog.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type NotificationPreferenceSource =
	| 'settings'
	| 'signup'
	| 'email_link'
	| 'admin'
	| 'newsletter_page'

export type NotificationCellState = Exclude<NotificationCellDefault, never>

type StoredPreferences = Map<string, boolean>

const cellKey = (kind: string, channel: string) => `${kind}:${channel}`

/**
 * Whether a cell delivers: locked always does, unavailable never does, and an
 * optional cell uses the stored choice or else the catalog default.
 */
export function resolveNotificationCell(
	kind: NotificationKind,
	channel: NotificationChannel,
	stored: boolean | undefined,
): boolean {
	const cell = notificationCellDefault(kind, channel)
	if (cell === 'locked') return true
	if (cell === 'na') return false
	return stored ?? cell === 'on'
}

export async function loadStoredNotificationPreferences(
	db: D1Database,
	userId: string,
): Promise<StoredPreferences> {
	const rows = await db
		.prepare(
			`SELECT kind, channel, enabled FROM notification_preferences WHERE user_id = ?`,
		)
		.bind(userId)
		.all<{ kind: string; channel: string; enabled: number }>()
	return new Map(
		rows.results.map((row) => [
			cellKey(row.kind, row.channel),
			row.enabled === 1,
		]),
	)
}

/**
 * Whether a cell delivers, throwing when storage cannot answer. Locked cells
 * skip storage entirely.
 */
export async function readNotificationCell(
	db: D1Database,
	input: {
		userId: string
		kind: NotificationKind
		channel: NotificationChannel
	},
): Promise<boolean> {
	const cell = notificationCellDefault(input.kind, input.channel)
	if (cell === 'locked') return true
	if (cell === 'na') return false
	const row = await db
		.prepare(
			`SELECT enabled FROM notification_preferences
			 WHERE user_id = ? AND kind = ? AND channel = ?`,
		)
		.bind(input.userId, input.kind, input.channel)
		.first<{ enabled: number }>()
	return resolveNotificationCell(
		input.kind,
		input.channel,
		row ? row.enabled === 1 : undefined,
	)
}

/**
 * The one check every notification path uses before it delivers. A storage
 * failure turns optional cells off, since the stored choice may be off.
 */
export async function isNotificationEnabled(
	db: D1Database,
	input: {
		userId: string
		kind: NotificationKind
		channel: NotificationChannel
	},
): Promise<boolean> {
	try {
		return await readNotificationCell(db, input)
	} catch (error) {
		console.warn('notification-preference-read-failed', error)
		return false
	}
}

/** Channels a kind delivers on for one person. */
export async function enabledNotificationChannels(
	db: D1Database,
	input: { userId: string; kind: NotificationKind },
): Promise<Set<NotificationChannel>> {
	let stored: StoredPreferences
	try {
		stored = await loadStoredNotificationPreferences(db, input.userId)
	} catch (error) {
		console.warn('notification-preference-read-failed', error)
		return new Set(
			notificationChannels.filter(
				(channel) => notificationCellDefault(input.kind, channel) === 'locked',
			),
		)
	}
	return new Set(
		notificationChannels.filter((channel) =>
			resolveNotificationCell(
				input.kind,
				channel,
				stored.get(cellKey(input.kind, channel)),
			),
		),
	)
}

/** Live account for a recipient address, when it has one. */
export async function findNotificationRecipientUserId(
	db: D1Database,
	email: string,
): Promise<string | null> {
	const row = await db
		.prepare(
			`SELECT stable_user_id FROM users WHERE lower(email) = ?${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(email.trim().toLowerCase())
		.first<{ stable_user_id: string }>()
	return row?.stable_user_id ?? null
}

export type NotificationPreferenceChange = {
	kind: NotificationKind
	channel: NotificationChannel
	enabled: boolean
}

/**
 * Stores optional cells. Locked and unavailable cells are rejected, so a
 * caller can never turn off a required notice or open a channel a kind does
 * not offer.
 */
export async function setNotificationPreferences(
	db: D1Database,
	input: {
		userId: string
		changes: ReadonlyArray<NotificationPreferenceChange>
		source: NotificationPreferenceSource
		now?: Date
		/** Leave a cell the account already set; only fill missing rows. */
		keepExisting?: boolean
	},
): Promise<number> {
	for (const change of input.changes) {
		if (!isOptionalNotificationCell(change.kind, change.channel)) {
			throw new Error(
				`${change.kind} cannot be changed on the ${change.channel} channel.`,
			)
		}
	}
	if (input.changes.length === 0) return 0
	const updatedAt = (input.now ?? new Date()).toISOString()
	const conflict = input.keepExisting
		? 'DO NOTHING'
		: `DO UPDATE SET
						enabled = excluded.enabled,
						source = excluded.source,
						updated_at = excluded.updated_at`
	const results = await db.batch(
		input.changes.map((change) =>
			db
				.prepare(
					`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?)
					 ON CONFLICT (user_id, kind, channel) ${conflict}`,
				)
				.bind(
					input.userId,
					change.kind,
					change.channel,
					change.enabled ? 1 : 0,
					input.source,
					updatedAt,
				),
		),
	)
	return results.reduce((sum, result) => sum + (result.meta?.changes ?? 0), 0)
}

/** The category switch: sets every optional cell in the category. */
export async function setNotificationCategory(
	db: D1Database,
	input: {
		userId: string
		categoryId: NotificationCategoryId
		enabled: boolean
		now?: Date
	},
) {
	await setNotificationPreferences(db, {
		userId: input.userId,
		changes: optionalCategoryCells(input.categoryId).map((cell) => ({
			...cell,
			enabled: input.enabled,
		})),
		source: 'settings',
		now: input.now,
	})
}

export type NotificationSettingsCell = 'on' | 'off' | 'locked' | 'na'

export type NotificationSettings = Record<
	string,
	Record<NotificationChannel, NotificationSettingsCell>
>

/** Every cell's current state for the settings page. */
export async function loadNotificationSettings(
	db: D1Database,
	userId: string,
): Promise<NotificationSettings> {
	const stored = await loadStoredNotificationPreferences(db, userId)
	const settings: NotificationSettings = {}
	for (const category of notificationCategories) {
		for (const kind of category.kinds) {
			const cells = {} as Record<NotificationChannel, NotificationSettingsCell>
			for (const channel of notificationChannels) {
				const cell = notificationCellDefault(kind.id, channel)
				cells[channel] =
					cell === 'locked' || cell === 'na'
						? cell
						: resolveNotificationCell(
									kind.id,
									channel,
									stored.get(cellKey(kind.id, channel)),
							  )
							? 'on'
							: 'off'
			}
			settings[kind.id] = cells
		}
	}
	return settings
}
