import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { insertCommunityReport, resolveCommunityReportRow } from './repo.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const migrationFileName = '0385-community-report-open-per-reporter.sql'

function readMigration(fileName: string) {
	return readFileSync(new URL(fileName, migrationsDirectory), 'utf8')
}

function databaseWithMigrations(include: (fileName: string) => boolean) {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	for (const fileName of readdirSync(migrationsDirectory)
		.filter((entry) => entry.endsWith('.sql') && include(entry))
		.sort()) {
		sqlite.exec(readMigration(fileName))
	}
	return sqlite
}

function reportRow(id: string, reporter: string, listing = 'listing-1') {
	return {
		id,
		listing_id: listing,
		listing_name: '@owner/pkg',
		listing_owner_user_id: 'owner-1',
		reporter_user_id: reporter,
		reason: 'spam',
		status: 'open' as const,
		resolved_by_user_id: null,
		resolved_at: null,
		resolution_note: null,
	}
}

test('0385 keeps the earliest open report per reporter and listing and dismisses later duplicates', () => {
	const sqlite = databaseWithMigrations((entry) => entry < migrationFileName)
	const insert = sqlite.prepare(
		`INSERT INTO community_reports (
			id, listing_id, listing_name, listing_owner_user_id, reporter_user_id,
			reason, status, created_at
		) VALUES (?, ?, '@owner/pkg', 'owner-1', ?, 'spam', ?, ?)`,
	)
	insert.run('a-first', 'listing-1', 'reporter-1', 'open', '2026-01-01')
	insert.run('a-second', 'listing-1', 'reporter-1', 'open', '2026-01-02')
	insert.run('a-third', 'listing-1', 'reporter-1', 'open', '2026-01-02')
	insert.run(
		'b-other-reporter',
		'listing-1',
		'reporter-2',
		'open',
		'2026-01-03',
	)
	insert.run('c-other-listing', 'listing-2', 'reporter-1', 'open', '2026-01-03')
	insert.run('d-resolved', 'listing-1', 'reporter-1', 'resolved', '2025-12-01')

	sqlite.exec(readMigration(migrationFileName))

	const statuses = Object.fromEntries(
		(
			sqlite
				.prepare(`SELECT id, status FROM community_reports ORDER BY id`)
				.all() as Array<{ id: string; status: string }>
		).map((row) => [row.id, row.status]),
	)
	expect(statuses).toEqual({
		'a-first': 'open',
		'a-second': 'dismissed',
		'a-third': 'dismissed',
		'b-other-reporter': 'open',
		'c-other-listing': 'open',
		'd-resolved': 'resolved',
	})
})

test('a repeat report from the same reporter inserts nothing until the open report is handled', async () => {
	const db = createD1FromSqlite(databaseWithMigrations(() => true))

	expect(
		await insertCommunityReport(db, reportRow('first', 'reporter-1')),
	).toBe(true)
	expect(
		await insertCommunityReport(db, reportRow('repeat', 'reporter-1')),
	).toBe(false)
	expect(
		await insertCommunityReport(db, reportRow('other', 'reporter-2')),
	).toBe(true)
	expect(
		await db
			.prepare(
				`SELECT id FROM community_reports
				WHERE listing_id = 'listing-1' AND reporter_user_id = 'reporter-1'`,
			)
			.all<{ id: string }>(),
	).toMatchObject({ results: [{ id: 'first' }] })

	await resolveCommunityReportRow(db, {
		reportId: 'first',
		status: 'dismissed',
		resolvedByUserId: 'admin-1',
		resolutionNote: null,
	})
	expect(
		await insertCommunityReport(db, reportRow('later', 'reporter-1')),
	).toBe(true)
})
