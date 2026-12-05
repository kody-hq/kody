import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	buildClientVersionReport,
	queryClientVersionBins,
} from './admin-client-version-data.ts'

test('age curves count active installs and distinct users separately and ignore unknown dates', async () => {
	const now = new Date('2026-07-31T00:00:00.000Z')
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		readFileSync(
			new URL('../../migrations/0354-client-installs.sql', import.meta.url),
			'utf8',
		),
	)
	const insert = sqlite.prepare(`INSERT INTO client_installs
		(client, install_id, user_id, version, built_at, first_seen_at, last_seen_at)
		VALUES (?, ?, ?, '3.68.9', ?, '2026-01-01T00:00:00.000Z', ?)`)
	insert.run(
		'cli',
		'old-install',
		'user-1',
		'2026-06-30T23:59:59.999Z',
		'2026-07-01T00:00:00.000Z',
	)
	insert.run(
		'cli',
		'new-install',
		'user-1',
		'2026-07-01T00:00:00.000Z',
		now.toISOString(),
	)
	insert.run('cli', 'old-unknown', 'user-2', null, now.toISOString())
	insert.run('cli', null, 'legacy', null, now.toISOString())
	insert.run(
		'cli',
		null,
		'opted-out',
		'2026-01-31T23:59:59.999Z',
		now.toISOString(),
	)
	insert.run(
		'desktop',
		'desktop-install',
		null,
		'2026-07-30T00:00:00.000Z',
		now.toISOString(),
	)
	insert.run(
		'desktop',
		'stale-install',
		'stale',
		'2026-01-01T00:00:00.000Z',
		'2026-06-30T23:59:59.999Z',
	)
	const bins = await queryClientVersionBins(createD1FromSqlite(sqlite), now)
	const { series } = buildClientVersionReport(bins, 30)
	expect(series).toEqual([
		{
			mode: 'installs',
			clients: [
				{
					client: 'cli',
					active: 3,
					known: 2,
					points: [{ days: 30, older: 1, percent: 50 }],
				},
				{
					client: 'desktop',
					active: 1,
					known: 1,
					points: [{ days: 30, older: 0, percent: 0 }],
				},
			],
		},
		{
			mode: 'users',
			clients: [
				{
					client: 'cli',
					active: 4,
					known: 2,
					points: [{ days: 30, older: 2, percent: 100 }],
				},
				{
					client: 'desktop',
					active: 0,
					known: 0,
					points: [{ days: 30, older: 0, percent: null }],
				},
			],
		},
	])
	const report = buildClientVersionReport(bins)
	expect(report.series[0]?.clients[0]?.points).toHaveLength(181)
	expect(report.series[1]?.clients[0]?.points[180]).toEqual({
		days: 180,
		older: 1,
		percent: 50,
	})
	expect(
		buildClientVersionReport(bins, 181).series[1]?.clients[0]?.points[0],
	).toEqual({ days: 181, older: 0, percent: 0 })
	sqlite.close()
})
