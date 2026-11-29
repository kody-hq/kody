const isoDayKeyLength = 'YYYY-MM-DD'.length
const isoMonthKeyLength = 'YYYY-MM'.length
const utcDayMs = 24 * 60 * 60 * 1000

/** UTC calendar day key, for example `2026-07-08`. */
export function utcDayKey(date: Date) {
	return date.toISOString().slice(0, isoDayKeyLength)
}

/**
 * UTC Monday that starts the week containing `date`, for example
 * `2026-07-06` for Sunday 2026-07-12.
 */
export function utcWeekStart(date: Date) {
	const daysSinceMonday = (date.getUTCDay() + 6) % 7
	return utcDayKey(new Date(date.getTime() - daysSinceMonday * utcDayMs))
}

/** 00:00 UTC of the day after `date`. */
export function nextUtcDayStart(date: Date) {
	return utcMidnightDaysAfter(date, 1)
}

/** 00:00 UTC of the Monday after the week containing `date`. */
export function nextUtcWeekStart(date: Date) {
	const daysSinceMonday = (date.getUTCDay() + 6) % 7
	return utcMidnightDaysAfter(date, 7 - daysSinceMonday)
}

function utcMidnightDaysAfter(date: Date, days: number) {
	const start = new Date(date)
	start.setUTCHours(24 * days, 0, 0, 0)
	return start
}

/** UTC calendar month key, for example `2026-07`. */
export function utcMonthKey(date: Date) {
	return date.toISOString().slice(0, isoMonthKeyLength)
}

/** Day key of an ISO 8601 UTC timestamp string, for example `2026-07-08`. */
export function isoTimestampDayKey(isoTimestamp: string) {
	return isoTimestamp.slice(0, isoDayKeyLength)
}

const sqliteTimestampLength = 'YYYY-MM-DD HH:MM:SS'.length

/**
 * UTC timestamp matching SQLite's CURRENT_TIMESTAMP format, for example
 * `2026-07-08 07:41:00`. Use for columns whose schema default is
 * CURRENT_TIMESTAMP so values written from JS sort consistently with values
 * written by the database.
 */
export function utcSqliteTimestamp(date: Date) {
	return date.toISOString().replace('T', ' ').slice(0, sqliteTimestampLength)
}
