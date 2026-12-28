import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { signupDays, activationWeeks } from './admin-activation-weeks.ts'

test('counts ordered first actions within seven days for fully observed signup weeks', async () => {
	using db = new DatabaseSync(':memory:')
	db.exec(`CREATE TABLE users(created_at TEXT, first_mcp_connected_at TEXT, first_search_at TEXT, first_execute_at TEXT, first_saved_package_at TEXT, deleted_at TEXT);
 INSERT INTO users VALUES
 ('2026-06-28 22:00','2026-06-29',NULL,'2026-06-30','2026-07-01',NULL),
 ('2026-07-05 12:00:00','2026-07-05T12:01:00Z','2026-07-05 12:02','2026-07-05 12:02','2026-07-12 12:00',NULL),
 ('2026-07-02 12:00','2026-07-03','2026-07-02 12:30','2026-07-02 13:00','2026-07-09 12:01',NULL),
 ('2026-07-02',NULL,NULL,'2026-07-02','2026-07-02',NULL),
 ('2026-07-02',NULL,NULL,NULL,NULL,'2026-07-04'),
 ('2026-07-06',NULL,NULL,NULL,NULL,NULL),
 ('2026-07-13',NULL,NULL,NULL,NULL,NULL);`)
	const days = await signupDays(createD1FromSqlite(db), '2026-05-01')
	const weeks = activationWeeks(days.results, new Date('2026-07-15'))
	expect(weeks).toHaveLength(8)
	expect(weeks.at(-1)).toEqual({
		weekStart: '2026-06-29',
		signups: 3,
		connected: 2,
		executed: 1,
		saved: 1,
		searched: 2,
		searchExecuted: 2,
		searchSaved: 1,
	})
	expect(weeks.at(-2)).toEqual({
		weekStart: '2026-06-22',
		signups: 1,
		connected: 1,
		executed: 1,
		saved: 1,
		searched: 0,
		searchExecuted: 0,
		searchSaved: 0,
	})
	expect(weeks.slice(0, -2).every((w) => w.signups === 0)).toBe(true)
})
