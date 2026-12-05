import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { checkRequiredDataBackfills } from '../../../../tools/ci/required-data-backfills.ts'
import {
	isDataBackfillComplete,
	runDataBackfillPage,
	type DataBackfill,
} from './data-backfills.ts'

test('backfill resumes apply and bounded verification before opening either gate', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const migration = readFileSync(
		new URL(
			'../../migrations/0363-data-backfill-progress.sql',
			import.meta.url,
		),
		'utf8',
	)
	sqlite.exec(migration)
	sqlite.exec('CREATE TABLE fixture (id TEXT PRIMARY KEY, value INTEGER)')
	const d1 = createD1FromSqlite(sqlite)
	const db = Object.assign(d1, { withSession: () => d1 })
	const applyCursors: Array<string | null> = []
	const verifyCursors: Array<string | null> = []
	let failVerification = true
	let active = 0
	let peak = 0
	const job: DataBackfill = {
		id: 'fixture',
		async apply(db, cursor) {
			applyCursors.push(cursor)
			const ids = cursor === null ? ['1', '2', '3'] : ['4', '5', '6']
			await db.batch(
				ids.map((id) =>
					db.prepare('INSERT OR IGNORE INTO fixture VALUES (?, 1)').bind(id),
				),
			)
			return cursor === null ? '3' : null
		},
		async listVerification(_db, cursor) {
			verifyCursors.push(cursor)
			return cursor === null
				? { keys: ['1', '2', '3', '4', '5'], nextCursor: '5' }
				: { keys: ['6'], nextCursor: null }
		},
		async verify(db, key) {
			peak = Math.max(peak, ++active)
			const row = await db
				.prepare('SELECT value FROM fixture WHERE id = ?')
				.bind(key)
				.first<{ value: number }>()
			active--
			return row?.value === 1 && !(key === '6' && failVerification)
		},
	}
	const checkDeploy = (required: ReadonlyArray<string>) =>
		checkRequiredDataBackfills({
			required,
			query: (id) => isDataBackfillComplete(db, id),
		})
	await expect(checkDeploy([])).resolves.toBeUndefined()
	await expect(checkDeploy([job.id])).rejects.toThrow(
		'Required data backfills incomplete: fixture',
	)
	for (let page = 0; page < 3; page++) await runDataBackfillPage(db, job)
	expect(applyCursors).toEqual([null, '3'])
	expect(peak).toBe(4)
	await expect(runDataBackfillPage(db, job)).rejects.toThrow(
		'Backfill verification failed',
	)
	await expect(isDataBackfillComplete(db, job.id)).resolves.toBe(false)
	await expect(checkDeploy([job.id])).rejects.toThrow(
		'Required data backfills incomplete',
	)
	failVerification = false
	await runDataBackfillPage(db, job)
	await runDataBackfillPage(db, job)
	expect(verifyCursors).toEqual([null, '5', '5'])
	await expect(isDataBackfillComplete(db, job.id)).resolves.toBe(true)
	await expect(checkDeploy([job.id])).resolves.toBeUndefined()
	sqlite.exec(migration)
	await expect(checkDeploy([job.id])).resolves.toBeUndefined()
})
