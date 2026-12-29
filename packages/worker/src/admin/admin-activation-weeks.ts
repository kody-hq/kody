import { utcWeekStart } from '@kody-internal/shared/date-keys.ts'
import type { ActivationWeek } from '#universal/loader-data.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

type SignupDay = Omit<ActivationWeek, 'weekStart' | 'signups'> & {
	day: string
	n: number
}

// Compare instants, since created_at can be SQLite text and stamps use ISO.
// Each later count requires every earlier first occurrence on that path.
export function signupDays(db: D1Database, cutoff: string) {
	return db
		.prepare(`
 WITH stamps AS (
 SELECT substr(created_at,1,10) AS day, julianday(created_at) AS start,
 julianday(first_mcp_connected_at) AS connected,
 julianday(first_search_at) AS searched,
 julianday(first_execute_at) AS executed,
 julianday(first_saved_package_at) AS saved
 FROM users WHERE created_at >= ?${andLiveDeletedAtSql()}
 )
 SELECT day, count(*) AS n,
 count(*) FILTER (WHERE connected BETWEEN start AND start + 7) AS connected,
 count(*) FILTER (WHERE connected >= start AND executed BETWEEN connected AND start + 7) AS executed,
 count(*) FILTER (WHERE connected >= start AND executed >= connected AND saved BETWEEN executed AND start + 7) AS saved,
 count(*) FILTER (WHERE searched BETWEEN start AND start + 7) AS searched,
 count(*) FILTER (WHERE searched >= start AND executed BETWEEN searched AND start + 7) AS searchExecuted,
 count(*) FILTER (WHERE searched >= start AND executed >= searched AND saved BETWEEN executed AND start + 7) AS searchSaved
 FROM stamps GROUP BY day ORDER BY day
 `)
		.bind(cutoff)
		.all<SignupDay>()
}

export function activationWeeks(
	days: Array<SignupDay>,
	now: Date,
): Array<ActivationWeek> {
	// Skip this signup week and the last one so even Sunday signups have seven days.
	const monday = Date.parse(utcWeekStart(now))
	const weeks = Array.from({ length: 8 }, (_, i) => ({
		weekStart: new Date(monday - (9 - i) * 7 * 86400000)
			.toISOString()
			.slice(0, 10),
		signups: 0,
		connected: 0,
		executed: 0,
		saved: 0,
		searched: 0,
		searchExecuted: 0,
		searchSaved: 0,
	}))
	for (const day of days) {
		const start = utcWeekStart(new Date(day.day))
		const week = weeks.find((w) => w.weekStart === start)
		if (!week) continue
		week.signups += day.n
		week.connected += day.connected
		week.executed += day.executed
		week.saved += day.saved
		week.searched += day.searched
		week.searchExecuted += day.searchExecuted
		week.searchSaved += day.searchSaved
	}
	return weeks
}
