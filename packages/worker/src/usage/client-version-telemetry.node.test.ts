import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { pruneClientInstallsForRetention } from '#app/retention.ts'
import {
	buildClientVersionReport,
	queryClientVersionBins,
} from './admin-client-version-data.ts'
import {
	createClientVersionRecorder,
	parseClientVersion,
} from './client-version-telemetry.ts'

const now = new Date('2026-08-01T15:00:00.000Z')
const nextDay = new Date('2026-08-02T04:00:00.000Z')
const builtAt = '2026-07-01T00:00:00.000Z'
const installId = '120b3425-b6ec-4466-b4f3-f194d9a1f112'
const headers = new Headers({
	'x-kody-client': 'cli',
	'x-kody-client-version': '3.68.9',
	'x-kody-client-built-at': builtAt,
	'x-kody-client-platform': 'linux/x64/node26',
	'x-kody-client-install-id': installId,
})

function fixture() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		readFileSync(
			new URL('../../migrations/0354-client-installs.sql', import.meta.url),
			'utf8',
		),
	)
	const queries: Array<string> = []
	const APP_DB = createD1FromSqlite(sqlite, { queries })
	const writeDataPoint = vi.fn()
	return {
		sqlite,
		queries,
		writeDataPoint,
		frame: {
			env: { APP_DB, CLIENT_VERSION_EVENTS: { writeDataPoint } },
			surface: 'api' as const,
			now,
		},
	}
}

test('accepts the exact legacy CLI User-Agent only when new headers are absent', () => {
	const legacy = new Headers({ 'user-agent': '@kodycodes/cli/3.68.9' })
	expect(parseClientVersion(legacy, 'api', now)).toEqual({
		client: 'cli',
		version: '3.68.9',
		builtAt: null,
		platform: null,
		installId: null,
	})
	expect(parseClientVersion(legacy, 'website', now)).toBeNull()
	legacy.set('x-kody-client', 'mobile')
	expect(parseClientVersion(legacy, 'api', now)).toBeNull()
	legacy.delete('x-kody-client')
	legacy.set('user-agent', '@kodycodes/cli/3.68.9 some-agent')
	expect(parseClientVersion(legacy, 'api', now)).toBeNull()
})

test('invalid metadata cannot be stored as platform, install ID, or build date', () => {
	const malformed = new Headers(headers)
	malformed.set('x-kody-client-built-at', '2026-02-30T00:00:00.000Z')
	malformed.set('x-kody-client-install-id', 'not-a-uuid')
	malformed.set('x-kody-client-platform', 'host.example.com')
	expect(parseClientVersion(malformed, 'api', now)).toEqual({
		client: 'cli',
		version: '3.68.9',
		builtAt: null,
		platform: null,
		installId: null,
	})
	malformed.set('x-kody-client-version', '3.68.9-01')
	expect(parseClientVersion(malformed, 'api', now)).toBeNull()
})

test('deduplicates same-day writes and Analytics Engine points, including across isolates', async () => {
	const { frame, sqlite, queries, writeDataPoint } = fixture()
	const record = createClientVersionRecorder()
	const userId = vi.fn(() => 'actor')
	const sighting = { ...frame, headers, userId }
	await Promise.all([record(sighting), record(sighting)])
	expect(queries).toHaveLength(1)
	expect(userId).toHaveBeenCalledTimes(2)
	await createClientVersionRecorder()(sighting)
	expect(writeDataPoint).toHaveBeenCalledTimes(1)
	expect(writeDataPoint).toHaveBeenCalledWith({
		indexes: ['cli'],
		blobs: ['cli', '3.68.9', 'linux/x64/node26', builtAt],
		doubles: [1],
	})
	const upgraded = new Headers(headers)
	upgraded.set('x-kody-client-version', '3.68.10')
	await record({ ...sighting, now: nextDay, headers: upgraded })
	expect(
		sqlite
			.prepare(
				'SELECT install_id, version, first_seen_at, last_seen_at FROM client_installs',
			)
			.all(),
	).toEqual([
		{
			install_id: installId,
			version: '3.68.10',
			first_seen_at: now.toISOString(),
			last_seen_at: nextDay.toISOString(),
		},
	])
	expect(writeDataPoint).toHaveBeenCalledTimes(2)
})

test('desktop sign-in attributes an existing same-day sighting without a second analytics point', async () => {
	const { frame, sqlite, writeDataPoint } = fixture()
	const desktop = new Headers(headers)
	desktop.set('x-kody-client', 'desktop')
	desktop.set('x-kody-client-platform', 'darwin/arm64')
	const record = createClientVersionRecorder()
	const sighting = { ...frame, surface: 'website' as const, headers: desktop }
	await record({ ...sighting, userId: () => null })
	await record({ ...sighting, userId: () => 'desktop-user' })
	const row = sqlite.prepare(
		'SELECT user_id, last_seen_at FROM client_installs',
	)
	expect(row.get()).toEqual({
		user_id: 'desktop-user',
		last_seen_at: now.toISOString(),
	})
	expect(writeDataPoint).toHaveBeenCalledTimes(1)
	await record({ ...sighting, now: nextDay, userId: () => null })
	expect(row.get()).toEqual({
		user_id: 'desktop-user',
		last_seen_at: nextDay.toISOString(),
	})
	expect(writeDataPoint).toHaveBeenCalledTimes(2)
})

test('desktop sign-in uses the signed-in build after a same-day update', async () => {
	const { frame, sqlite, writeDataPoint } = fixture()
	const desktop = new Headers(headers)
	desktop.set('x-kody-client', 'desktop')
	desktop.set('x-kody-client-platform', 'darwin/arm64')
	const record = createClientVersionRecorder()
	const sighting = { ...frame, surface: 'website' as const, headers: desktop }
	await record({ ...sighting, userId: () => null })
	const updated = new Headers(desktop)
	updated.set('x-kody-client-version', '3.68.10')
	updated.set('x-kody-client-built-at', '2026-07-31T00:00:00.000Z')
	await record({ ...sighting, headers: updated, userId: () => 'desktop-user' })
	expect(
		sqlite
			.prepare('SELECT user_id, version, built_at FROM client_installs')
			.get(),
	).toEqual({
		user_id: 'desktop-user',
		version: '3.68.10',
		built_at: '2026-07-31T00:00:00.000Z',
	})
	expect(writeDataPoint).toHaveBeenCalledTimes(1)
})

test('signed-out opt-out is skipped; signed-in opt-out and legacy are user-only', async () => {
	const { frame, sqlite, queries, writeDataPoint } = fixture()
	const noInstall = new Headers(headers)
	noInstall.delete('x-kody-client-install-id')
	const record = createClientVersionRecorder()
	await record({ ...frame, headers: noInstall, userId: () => null })
	expect(queries).toHaveLength(0)
	expect(writeDataPoint).not.toHaveBeenCalled()
	await record({ ...frame, headers: noInstall, userId: () => 'opted-out' })
	await record({
		...frame,
		headers: new Headers({ 'user-agent': '@kodycodes/cli/3.61.2' }),
		userId: () => 'legacy',
	})
	expect(
		sqlite
			.prepare(
				'SELECT user_id, install_id, version, built_at FROM client_installs ORDER BY user_id',
			)
			.all(),
	).toEqual([
		{ user_id: 'legacy', install_id: null, version: '3.61.2', built_at: null },
		{
			user_id: 'opted-out',
			install_id: null,
			version: '3.68.9',
			built_at: builtAt,
		},
	])
})

test('opted-out users retain separately observed versions for the oldest-active-build report', async () => {
	const { frame, sqlite } = fixture()
	const record = createClientVersionRecorder()
	const older = new Headers(headers)
	older.delete('x-kody-client-install-id')
	const newer = new Headers(older)
	newer.set('x-kody-client-version', '3.68.10')
	newer.set('x-kody-client-built-at', '2026-07-31T00:00:00.000Z')
	const userId = () => 'opted-out'
	await record({ ...frame, headers: older, userId })
	await record({ ...frame, headers: newer, userId })
	await record({ ...frame, now: nextDay, headers: newer, userId })
	expect(
		sqlite
			.prepare(
				'SELECT version, last_seen_at FROM client_installs ORDER BY last_seen_at',
			)
			.all(),
	).toEqual([
		{ version: '3.68.9', last_seen_at: now.toISOString() },
		{ version: '3.68.10', last_seen_at: nextDay.toISOString() },
	])
	const report = buildClientVersionReport(
		await queryClientVersionBins(frame.env.APP_DB, nextDay),
		30,
	)
	expect(
		report.series.find((series) => series.mode === 'users')?.clients[0],
	).toEqual({
		client: 'cli',
		active: 1,
		known: 1,
		points: [{ days: 30, older: 1, percent: 100 }],
	})
})

test('recorder does not throw on D1 or Analytics Engine failure', async () => {
	const { frame, sqlite, writeDataPoint } = fixture()
	const record = createClientVersionRecorder()
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	try {
		const sighting = { ...frame, headers, userId: () => null }
		const brokenDb = {
			prepare: () => {
				throw new Error('D1 unavailable')
			},
		} as unknown as D1Database
		await expect(
			record({ ...sighting, env: { APP_DB: brokenDb } }),
		).resolves.toBeUndefined()
		writeDataPoint.mockImplementation(() => {
			throw new Error('AE unavailable')
		})
		await expect(record(sighting)).resolves.toBeUndefined()
		expect(warn.mock.calls).toEqual([
			['client-version-record-failed', 'Error'],
			['client-version-analytics-write-failed', 'Error'],
		])
		expect(
			sqlite.prepare('SELECT install_id FROM client_installs').get(),
		).toEqual({ install_id: installId })
	} finally {
		warn.mockRestore()
	}
})

test('retention deletes only clients last seen more than 180 days ago', async () => {
	const { frame, sqlite } = fixture()
	const record = createClientVersionRecorder()
	await record({
		...frame,
		now: new Date('2026-01-01T15:00:00.000Z'),
		headers,
		userId: () => 'stale',
	})
	await record({
		...frame,
		headers: new Headers({ 'user-agent': '@kodycodes/cli/3.68.9' }),
		userId: () => 'active',
	})
	expect(
		await pruneClientInstallsForRetention({ db: frame.env.APP_DB, now }),
	).toEqual({ selected: 1, deleted: 1 })
	expect(sqlite.prepare('SELECT user_id FROM client_installs').all()).toEqual([
		{ user_id: 'active' },
	])
})
