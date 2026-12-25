import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { anonymousHtmlStaleRefreshEnabled } from '#app/anonymous-html-stale-refresh-flag.ts'

type Row = { enabled: number; rollout_percent: number | null } | null

/** A flags table whose reads settle only when the test says so. */
function flagDatabase() {
	const reads: Array<{
		key: unknown
		land: (row: Row) => void
		fail: (error: Error) => void
	}> = []
	const sessions: Array<unknown> = []
	const prepare = (sql: string) => ({
		bind: (key: unknown) => ({
			first: () =>
				new Promise<Row>((resolve, reject) => {
					expect(sql).toContain('FROM feature_flags WHERE key = ?')
					reads.push({ key, land: resolve, fail: reject })
				}),
		}),
	})
	return {
		reads,
		sessions,
		env: {
			APP_DB: {
				prepare,
				withSession: (constraint: unknown) => {
					sessions.push(constraint)
					return { prepare }
				},
			} as unknown as D1Database,
		},
	}
}

const page = (path = '/pricing') => new Request(`https://kody.codes${path}`)
/** Let a landed read reach the isolate's state. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
const advance = (seconds: number) =>
	vi.setSystemTime(Date.now() + seconds * 1000)

beforeEach(() => {
	resetIsolateState()
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date('2026-06-01T00:00:00Z'))
})
afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
})

test('no request waits for the flag: it is off until one background read of the primary lands', async () => {
	const db = flagDatabase()
	// The answer is synchronous while the read is still out.
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(false)
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page('/docs'))).toBe(false)
	await settled()
	expect(db.reads).toHaveLength(1)
	expect(db.reads[0]!.key).toBe('anonymous-html-stale-refresh')
	expect(db.sessions).toEqual(['first-primary'])

	db.reads[0]!.land({ enabled: 1, rollout_percent: null })
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(true)
	expect(db.reads).toHaveLength(1)
})

test('without a database binding, a row, or an enabled row the flag is off', async () => {
	expect(anonymousHtmlStaleRefreshEnabled({}, page())).toBe(false)
	for (const row of [null, { enabled: 0, rollout_percent: null }]) {
		resetIsolateState()
		const db = flagDatabase()
		anonymousHtmlStaleRefreshEnabled(db.env, page())
		await settled()
		db.reads[0]!.land(row)
		await settled()
		expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(false)
	}
})

test('the flag is read at most once every 30 seconds, and a rollback lands with the next read', async () => {
	const db = flagDatabase()
	anonymousHtmlStaleRefreshEnabled(db.env, page())
	await settled()
	db.reads[0]!.land({ enabled: 1, rollout_percent: null })
	await settled()
	for (let second = 0; second < 30; second += 1) {
		expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(true)
		advance(1)
	}
	await settled()
	expect(db.reads).toHaveLength(1)

	// 31 seconds after the last read started, the next request starts another
	// and is itself still answered from the old value.
	advance(1)
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(true)
	await settled()
	expect(db.reads).toHaveLength(2)
	db.reads[1]!.land({ enabled: 0, rollout_percent: null })
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(false)
})

test('a failed read turns the flag off', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const db = flagDatabase()
	anonymousHtmlStaleRefreshEnabled(db.env, page())
	await settled()
	db.reads[0]!.land({ enabled: 1, rollout_percent: null })
	await settled()
	advance(31)
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(true)
	await settled()
	db.reads[1]!.fail(new Error('D1_ERROR: overloaded'))
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(false)
	expect(warn).toHaveBeenCalledExactlyOnceWith(
		'anonymous-html-stale-refresh-flag-read-failed',
		{ error: 'Error: D1_ERROR: overloaded' },
	)

	// A database without the flags table has no flag; that is not a failure.
	advance(31)
	anonymousHtmlStaleRefreshEnabled(db.env, page())
	await settled()
	db.reads[2]!.fail(new Error('D1_ERROR: no such table: feature_flags'))
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(false)
	expect(warn).toHaveBeenCalledTimes(1)
})

test('a read that hangs turns the flag off after 10 seconds, so a rollback reaches a serving isolate within 40', async () => {
	const db = flagDatabase()
	anonymousHtmlStaleRefreshEnabled(db.env, page())
	await settled()
	db.reads[0]!.land({ enabled: 1, rollout_percent: null })
	await settled()

	// The switch is turned off right after that read. The isolate keeps
	// serving; its next read starts 30 seconds later and never answers.
	let onForSeconds = 0
	for (let second = 1; second <= 60; second += 1) {
		advance(1)
		if (anonymousHtmlStaleRefreshEnabled(db.env, page())) onForSeconds = second
	}
	await settled()
	// The read started at second 31; ten seconds later the answer is off.
	expect(onForSeconds).toBe(41)
	// It is started again every 30 seconds, and stays off while none lands.
	expect(db.reads).toHaveLength(2)
	advance(5)
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(false)
	await settled()
	expect(db.reads).toHaveLength(3)

	// A hung read that settles after its replacement does not set the flag.
	db.reads[1]!.land({ enabled: 1, rollout_percent: null })
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(false)
	// The latest one does, and the flag answers again.
	db.reads[2]!.land({ enabled: 1, rollout_percent: null })
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(db.env, page())).toBe(true)
})

test('an idle isolate answers from its last good read while the next one is out, for 5 minutes at most', async () => {
	const visitAfterIdle = async (idleSeconds: number) => {
		resetIsolateState()
		const db = flagDatabase()
		anonymousHtmlStaleRefreshEnabled(db.env, page())
		await settled()
		db.reads[0]!.land({ enabled: 1, rollout_percent: null })
		await settled()
		advance(idleSeconds)
		const first = anonymousHtmlStaleRefreshEnabled(db.env, page())
		await settled()
		expect(db.reads).toHaveLength(2)
		return { db, first }
	}

	// Visits a little over a minute apart keep their answer between reads.
	const minute = await visitAfterIdle(70)
	expect(minute.first).toBe(true)
	minute.db.reads[1]!.land({ enabled: 0, rollout_percent: null })
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(minute.db.env, page())).toBe(false)

	// The read that visit started is dropped by Workers and never answers:
	// the next visit is off, and on again once a read lands.
	const dropped = await visitAfterIdle(70)
	advance(70)
	expect(anonymousHtmlStaleRefreshEnabled(dropped.db.env, page())).toBe(false)
	await settled()
	dropped.db.reads[2]!.land({ enabled: 1, rollout_percent: null })
	await settled()
	expect(anonymousHtmlStaleRefreshEnabled(dropped.db.env, page())).toBe(true)

	expect((await visitAfterIdle(300)).first).toBe(true)
	expect((await visitAfterIdle(301)).first).toBe(false)
})

test('a rollout percent selects pages by path, the same for every visitor and query string', async () => {
	const paths = Array.from({ length: 400 }, (_, index) => `/docs/page-${index}`)
	const selected = async (percent: number) => {
		resetIsolateState()
		const db = flagDatabase()
		anonymousHtmlStaleRefreshEnabled(db.env, page())
		await settled()
		db.reads[0]!.land({ enabled: 1, rollout_percent: percent })
		await settled()
		const on = paths.filter((path) =>
			anonymousHtmlStaleRefreshEnabled(db.env, page(path)),
		)
		for (const path of paths) {
			expect(
				anonymousHtmlStaleRefreshEnabled(
					db.env,
					new Request(`https://kody.codes${path}?utm=x`, {
						headers: { 'User-Agent': 'another visitor' },
					}),
				),
			).toBe(on.includes(path))
		}
		return on
	}
	expect(await selected(0)).toHaveLength(0)
	expect(await selected(100)).toHaveLength(400)
	const tenth = await selected(10)
	expect(tenth.length).toBeGreaterThan(20)
	expect(tenth.length).toBeLessThan(60)
	// Raising the percent only adds pages.
	const half = await selected(50)
	expect(tenth.every((path) => half.includes(path))).toBe(true)
})
