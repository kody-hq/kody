import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import {
	consoleWarn,
	silenceExpectedConsoleWarns,
} from '#worker/test-support/console-spies.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	loadPackageAppLastOpened,
	recordPackageAppOpen,
} from './package-app-last-opened.ts'

function fixture() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const insertSource = sqlite.prepare(
		`INSERT INTO entity_sources (
		id, user_id, entity_kind, entity_id, repo_id, created_at, updated_at
	) VALUES (?, ?, 'package', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
	)
	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, has_app)
		VALUES (?, ?, ?, ?, 'Test app', ?, 1)`,
	)
	for (const [id, orgId, kodyId] of [
		['pkg-a', 'org-acme', 'app-a'],
		['pkg-b', 'org-acme', 'app-b'],
		['pkg-other', 'org-other', 'app-c'],
	] as const) {
		insertSource.run(`source-${id}`, orgId, id, `repo-${id}`)
		insertPackage.run(id, orgId, `@${orgId}/${kodyId}`, kodyId, `source-${id}`)
	}
	const db = createD1FromSqlite(sqlite)
	const recapWrites: Array<unknown> = []
	const env = {
		APP_DB: db,
		RECAP_EVENTS: {
			writeDataPoint: (point: unknown) => recapWrites.push(point),
		} as AnalyticsEngineDataset,
	}
	async function open(input: {
		orgId?: string
		personId?: string
		packageId: string | null
	}) {
		const deferred: Array<Promise<unknown>> = []
		runWithDeferredWork(
			(promise) => deferred.push(promise),
			() =>
				recordPackageAppOpen(env, {
					orgId: input.orgId ?? 'org-acme',
					personId: input.personId ?? 'person-ada',
					packageId: input.packageId,
				}),
		)
		await Promise.all(deferred)
		return deferred.length
	}
	function rows() {
		return sqlite
			.prepare(
				'SELECT package_id, org_id, person_id FROM package_app_last_opened ORDER BY package_id',
			)
			.all()
	}
	return { sqlite, db, env, open, rows, recapWrites }
}

afterEach(() => {
	vi.useRealTimers()
})

test('an app launch upserts one row per app, org, and person in deferred work', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const { db, open, rows, recapWrites } = fixture()
	vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'))
	expect(await open({ packageId: 'pkg-a' })).toBe(1)
	vi.setSystemTime(new Date('2026-12-04T11:00:00.000Z'))
	await open({ packageId: 'pkg-b' })
	vi.setSystemTime(new Date('2026-12-04T12:00:00.000Z'))
	await open({ packageId: 'pkg-a' })
	expect(rows()).toEqual([
		{ package_id: 'pkg-a', org_id: 'org-acme', person_id: 'person-ada' },
		{ package_id: 'pkg-b', org_id: 'org-acme', person_id: 'person-ada' },
	])
	expect(
		await loadPackageAppLastOpened(db, {
			orgId: 'org-acme',
			personId: 'person-ada',
		}),
	).toEqual(
		new Map([
			['app-a', '2026-12-04T12:00:00.000Z'],
			['app-b', '2026-12-04T11:00:00.000Z'],
		]),
	)
	expect(recapWrites).toHaveLength(3)
})

test('a launch without a person or app writes no row', async () => {
	const { open, rows } = fixture()
	expect(await open({ packageId: null })).toBe(0)
	expect(await open({ personId: '', packageId: 'pkg-a' })).toBe(0)
	expect(rows()).toEqual([])
})

test('a failed write never reaches the launch', async () => {
	silenceExpectedConsoleWarns(['package-app-last-opened-write-failed'])
	const { open } = fixture()
	await expect(open({ packageId: 'missing-package' })).resolves.toBe(1)
	expect(consoleWarn).toHaveBeenCalledWith(
		'package-app-last-opened-write-failed',
		expect.anything(),
	)
})

test('reads stay in the viewer, org, and a live package that org still owns', async () => {
	const { sqlite, db, open } = fixture()
	await open({ packageId: 'pkg-a' })
	await open({ packageId: 'pkg-b' })
	await open({ personId: 'person-grace', packageId: 'pkg-a' })
	await open({ orgId: 'org-other', packageId: 'pkg-other' })
	// A row keyed to the wrong org never matches.
	await open({ packageId: 'pkg-other' })
	sqlite.exec(
		`UPDATE saved_packages SET deleted_at = '2026-12-04T00:00:00.000Z' WHERE id = 'pkg-b'`,
	)
	const read = (orgId: string, personId: string) =>
		loadPackageAppLastOpened(db, { orgId, personId }).then((map) => [
			...map.keys(),
		])
	expect(await read('org-acme', 'person-ada')).toEqual(['app-a'])
	expect(await read('org-acme', 'person-grace')).toEqual(['app-a'])
	expect(await read('org-other', 'person-ada')).toEqual(['app-c'])
	sqlite.exec(
		`UPDATE saved_packages SET user_id = 'org-other' WHERE id = 'pkg-a'`,
	)
	expect(await read('org-acme', 'person-ada')).toEqual([])
})

test('deleting an app deletes its last-opened rows', async () => {
	const { sqlite, open, rows } = fixture()
	await open({ packageId: 'pkg-a' })
	await open({ packageId: 'pkg-b' })
	sqlite.exec(`DELETE FROM saved_packages WHERE id = 'pkg-a'`)
	expect(rows()).toEqual([
		{ package_id: 'pkg-b', org_id: 'org-acme', person_id: 'person-ada' },
	])
})
