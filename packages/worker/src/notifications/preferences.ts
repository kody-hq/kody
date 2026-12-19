import {
	isOptionalNotificationCell,
	notificationCategories,
	notificationCellDefault,
	notificationChannels,
	optionalCategoryCells,
	type NotificationCategoryId,
	type NotificationChannel,
	type NotificationKind,
} from '#universal/notification-catalog.ts'
import { sqlSourcesOf } from '@kody-internal/shared/state-machine.ts'
import { newsletterSignupState } from '#worker/newsletter/signup-state.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type NotificationPreferenceSource =
	| 'settings'
	| 'signup'
	| 'email_link'
	| 'admin'
	| 'newsletter_page'

type StoredPreferences = Map<string, boolean>

const cellKey = (kind: string, channel: string) => `${kind}:${channel}`

/**
 * Whether a cell delivers: locked always does, unavailable never does, and an
 * optional cell uses the stored choice or else the catalog default.
 */
function resolveNotificationCell(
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

type EnqueueConsentChange = (outboxId: string, now: Date) => Promise<void>

const replacePreferenceSql = `DO UPDATE SET
	enabled = excluded.enabled,
	source = excluded.source,
	updated_at = excluded.updated_at`

// Newsletter choices can arrive later than the event they describe. Check
// ordering in the write itself. Equal timestamps retain last-write-wins.
export const newsletterPreferenceConflictSql = `${replacePreferenceSql}
	WHERE julianday(notification_preferences.updated_at) <= julianday(excluded.updated_at)`

const unsubscribeGuard = sqlSourcesOf(newsletterSignupState, 'UNSUBSCRIBE')

/** Apply the verified account's saved opt-out to its public signup, including
 * when an email change would otherwise put that address back on the list.
 * The signup's source vocabulary predates settings. Keep its provenance and
 * leave the account's own source and the original confirmation time intact. */
export function mirrorNewsletterOptOut(
	db: D1Database,
	match: { userId: string; updatedAt: string } | { email: string },
) {
	const byAccount = 'userId' in match
	return db
		.prepare(
			`UPDATE newsletter_signups
			 SET status = 'unsubscribed', updated_at = np.updated_at,
			     source = CASE WHEN newsletter_signups.status = 'confirmed'
			                        AND np.source IN ('admin', 'email_link')
			                   THEN np.source ELSE newsletter_signups.source END
			 FROM users u JOIN notification_preferences np ON np.user_id = u.stable_user_id
			 WHERE u.email = newsletter_signups.email AND u.email_verified_at IS NOT NULL
			   AND u.deleted_at IS NULL AND u.deleting_at IS NULL
			   AND np.kind = 'newsletter' AND np.channel = 'email' AND np.enabled = 0
			   AND ${byAccount ? 'u.stable_user_id = ? AND np.updated_at = ?' : 'newsletter_signups.email = ?'}
			   AND ((newsletter_signups.status IN ${unsubscribeGuard}
			         AND julianday(newsletter_signups.updated_at) <= julianday(np.updated_at))
			        OR (newsletter_signups.status = 'unsubscribed'
			         AND julianday(newsletter_signups.updated_at) < julianday(np.updated_at)))`,
		)
		.bind(...(byAccount ? [match.userId, match.updatedAt] : [match.email]))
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
		enqueueConsentChange?: EnqueueConsentChange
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
	const now = input.now ?? new Date()
	const updatedAt = now.toISOString()
	const statements = input.changes.map((change) => {
		const conflict =
			change.kind === 'newsletter' && change.channel === 'email'
				? newsletterPreferenceConflictSql
				: replacePreferenceSql
		return db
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
			)
	})
	const newsletter = input.changes.findLast(
		({ kind, channel }) => kind === 'newsletter' && channel === 'email',
	)
	if (newsletter && !newsletter.enabled) {
		statements.push(
			mirrorNewsletterOptOut(db, { userId: input.userId, updatedAt }),
		)
	}
	// A settings choice can supersede a queued verification announcement.
	// Record its replacement in this batch only if the choice won the write.
	const outboxId =
		newsletter && input.source === 'settings' ? crypto.randomUUID() : null
	if (outboxId) {
		statements.push(
			db
				.prepare(
					`INSERT INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, created_at)
					 SELECT ?, u.stable_user_id, np.enabled, np.source, np.updated_at, ?
					 FROM users u JOIN notification_preferences np ON np.user_id = u.stable_user_id
					 WHERE u.stable_user_id = ? AND u.deleted_at IS NULL AND u.deleting_at IS NULL
					   AND u.email_verified_at IS NOT NULL
					   AND np.kind = 'newsletter' AND np.channel = 'email'
					   AND np.source = 'settings' AND np.updated_at = ?`,
				)
				.bind(outboxId, updatedAt, input.userId, updatedAt),
		)
	}
	const results = await db.batch(statements)
	if (outboxId && results.at(-1)?.meta.changes === 1) {
		await input.enqueueConsentChange?.(outboxId, now)
	}
	// Count changed preference cells only, even when a signup was mirrored.
	return results
		.slice(0, input.changes.length)
		.reduce((sum, result) => sum + (result.meta?.changes ?? 0), 0)
}

/** The category switch: sets every optional cell in the category. */
export async function setNotificationCategory(
	db: D1Database,
	input: {
		userId: string
		categoryId: NotificationCategoryId
		enabled: boolean
		now?: Date
		enqueueConsentChange?: EnqueueConsentChange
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
		enqueueConsentChange: input.enqueueConsentChange,
	})
}

type NotificationSettingsCell = 'on' | 'off' | 'locked' | 'na'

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
