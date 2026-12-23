import { utcDayKey, utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { chatCostMicroUsd, type ChatUsageDay } from '#universal/chat-pricing.ts'

/** Sparse org totals. An idle day inherits the previous closing balance. */
type ChatDayRow = ChatUsageDay & { bytes: number }

export function initializeChatUsage(sql: SqlStorage) {
	sql.exec(`CREATE TABLE IF NOT EXISTS chat_r2_days (
		day TEXT PRIMARY KEY NOT NULL,
		bytes INTEGER NOT NULL CHECK (bytes >= 0),
		peakBytes INTEGER NOT NULL,
		writes INTEGER NOT NULL,
		reads INTEGER NOT NULL
	)`)
}

/**
 * Record reads or a confirmed allocation change. UserMeter records allocation
 * changes in the same transaction and counts a positive stored-byte delta as
 * one PUT. Reservations, duplicate acknowledgements and deletes add no writes.
 */
export function recordChatUsage(
	sql: SqlStorage,
	now: Date,
	deltaBytes: number,
	reads: number,
) {
	const last = sql
		.exec<{ day: string; bytes: number }>(
			'SELECT day, bytes FROM chat_r2_days ORDER BY day DESC LIMIT 1',
		)
		.toArray()[0]
	// Different rooms can cross midnight in flight. Apply in commit order.
	const today = utcDayKey(now)
	const day = last && last.day > today ? last.day : today
	const before = last?.bytes ?? 0
	const bytes = before + deltaBytes
	sql.exec(
		`INSERT INTO chat_r2_days (day, bytes, peakBytes, writes, reads)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(day) DO UPDATE SET
			bytes = excluded.bytes,
			peakBytes = MAX(peakBytes, excluded.peakBytes),
			writes = writes + excluded.writes,
			reads = reads + excluded.reads`,
		day,
		bytes,
		Math.max(before, bytes),
		deltaBytes > 0 ? 1 : 0,
		reads,
	)
	if (last && last.day !== day) {
		// Both months the debit sweep can settle, plus one closing balance.
		sql.exec(
			`DELETE FROM chat_r2_days WHERE day < (
				SELECT MAX(day) FROM chat_r2_days
				WHERE day < date(?, 'start of month', '-1 month')
			)`,
			day,
		)
	}
}

/** No room scans, alarms or synthetic daily writes for standing storage. */
export function readChatCharges(sql: SqlStorage, now: Date) {
	const rows = sql
		.exec<ChatDayRow>(
			'SELECT * FROM chat_r2_days WHERE day <= ? ORDER BY day',
			utcDayKey(now),
		)
		.toArray()
	return chatMonthlyCharges(rows, now)
}

export function chatMonthlyCharges(rows: ReadonlyArray<ChatDayRow>, now: Date) {
	const charges: Record<string, number> = {}
	if (!rows.length) return charges
	const cursor = new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
	)
	let bytes = 0
	let index = 0
	const months = new Map<string, Array<ChatUsageDay>>()
	while (cursor <= now) {
		const day = utcDayKey(cursor)
		while (rows[index] && rows[index]!.day < day) {
			bytes = rows[index++]!.bytes
		}
		const row = rows[index]
		const month = utcMonthKey(cursor)
		const days = months.get(month) ?? []
		days.push(
			row?.day === day ? row : { day, peakBytes: bytes, writes: 0, reads: 0 },
		)
		months.set(month, days)
		cursor.setUTCDate(cursor.getUTCDate() + 1)
	}
	for (const [month, days] of months) charges[month] = chatCostMicroUsd(days)
	return charges
}
