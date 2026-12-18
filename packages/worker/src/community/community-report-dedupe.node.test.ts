import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	countResolvedListingReports,
	deleteCommunityListing,
	getCommunityListingPresence,
	getCommunityReportById,
	listCommunityReports,
	updateCommunityListing,
	insertCommunityReport,
	reserveCommunityReportAction,
	resolveCommunityReportRow,
} from './repo.ts'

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

test('dismissal and a reserved listing action exclude one another in either order', async () => {
	const sqlite = databaseWithMigrations(() => true)
	const db = createD1FromSqlite(sqlite)
	const dismiss = (reportId: string) =>
		resolveCommunityReportRow(db, {
			reportId,
			status: 'dismissed',
			resolvedByUserId: 'admin-1',
		})
	const read = sqlite.prepare(
		`SELECT status, pending_action, resolved_by_user_id FROM community_reports WHERE id = ?`,
	)
	await insertCommunityReport(db, reportRow('dismissed', 'reporter-1'))
	expect(await dismiss('dismissed')).toBe(true)
	for (const action of ['delist', 'delete'] as const) {
		expect(
			await reserveCommunityReportAction(db, { reportId: 'dismissed', action }),
		).toBe(false)
		const reportId = 'reserved-' + action
		const other = action === 'delist' ? 'delete' : 'delist'
		await insertCommunityReport(db, reportRow(reportId, 'reporter-1'))
		const complete = (attempt: 'delist' | 'delete') =>
			resolveCommunityReportRow(db, {
				reportId,
				status: 'resolved',
				action: attempt,
				resolvedByUserId: 'admin-2',
			})
		expect(await complete(action)).toBe(false)
		expect(await reserveCommunityReportAction(db, { reportId, action })).toBe(
			true,
		)
		expect(await dismiss(reportId)).toBe(false)
		expect(
			await reserveCommunityReportAction(db, { reportId, action: other }),
		).toBe(false)
		expect(await complete(other)).toBe(false)
		expect(read.get(reportId)).toEqual({
			status: 'open',
			pending_action: action,
			resolved_by_user_id: null,
		})
		expect(await reserveCommunityReportAction(db, { reportId, action })).toBe(
			true,
		)
		expect(await complete(action)).toBe(true)
		expect(await complete(action)).toBe(false)
		expect(await reserveCommunityReportAction(db, { reportId, action })).toBe(
			false,
		)
		expect(read.get(reportId)).toEqual({
			status: 'resolved',
			pending_action: null,
			resolved_by_user_id: 'admin-2',
		})
	}
	expect(read.get('dismissed')).toEqual({
		status: 'dismissed',
		pending_action: null,
		resolved_by_user_id: 'admin-1',
	})
})

test('a failed publish can restore only an unmoderated listing', async () => {
	const sqlite = databaseWithMigrations(() => true)
	const db = createD1FromSqlite(sqlite)
	sqlite.exec(`INSERT INTO community_listings (
		id, owner_user_id, package_id, source_id, kody_id, name, description,
		license, pinned_commit, status
	) VALUES ('listing-1', 'owner-1', 'package-1', 'source-1', 'pkg', 'Pkg',
		'Description', 'MIT', 'commit-1', 'delisted')`)
	const restore = (expectedResolvedReports = 0) =>
		updateCommunityListing(db, {
			listingId: 'listing-1',
			ownerUserId: 'owner-1',
			status: 'active',
			requireStatus: 'delisted',
			expectedResolvedReports,
		})
	await insertCommunityReport(db, reportRow('report-1', 'reporter-1'))
	expect(await restore()).toBe(true)
	sqlite.exec("UPDATE community_listings SET status = 'delisted'")
	const action = { reportId: 'report-1', action: 'delist' as const }
	expect(await reserveCommunityReportAction(db, action)).toBe(true)
	expect(await getCommunityReportById(db, 'report-1')).toMatchObject({
		pendingAction: 'delist',
	})
	expect(await listCommunityReports(db, { status: 'open' })).toMatchObject([
		{ pendingAction: 'delist' },
	])
	expect(await restore()).toBe(false)
	expect(
		await resolveCommunityReportRow(db, {
			...action,
			status: 'resolved',
			resolvedByUserId: 'admin-1',
		}),
	).toBe(true)
	expect(await getCommunityReportById(db, 'report-1')).toMatchObject({
		pendingAction: null,
	})
	expect(await restore()).toBe(false)
	expect(
		sqlite
			.prepare("SELECT status FROM community_listings WHERE id = 'listing-1'")
			.get(),
	).toEqual({ status: 'delisted' })

	// A later release can restore a listing reactivated after that decision.
	sqlite.exec("UPDATE community_listings SET status = 'active'")
	const previous = await countResolvedListingReports(db, 'listing-1')
	expect(previous).toBe(1)
	expect(
		await updateCommunityListing(db, {
			listingId: 'listing-1',
			ownerUserId: 'owner-1',
			expectedResolvedReports: previous,
			status: 'delisted',
			requireStatus: 'active',
		}),
	).toBe(true)
	expect(await restore(previous)).toBe(true)
})

test('a retained tombstone blocks a hard delete until permanent removal allows cleanup to resume', async () => {
	const sqlite = databaseWithMigrations(() => true)
	const db = createD1FromSqlite(sqlite)
	const listingId = 'listing-1'
	sqlite.exec(`INSERT INTO community_listings (
		id, owner_user_id, package_id, source_id, kody_id, name, description,
		license, pinned_commit, deleted_at
	) VALUES ('listing-1', 'owner-1', 'package-1', 'source-1', 'pkg', 'Pkg',
		'Description', 'MIT', 'commit-1', CURRENT_TIMESTAMP)`)
	await insertCommunityReport(db, reportRow('report-1', 'reporter-1'))
	const reserve = () =>
		reserveCommunityReportAction(db, { reportId: 'report-1', action: 'delete' })
	expect(() =>
		sqlite.exec(`UPDATE community_reports SET pending_action = 'dismiss'`),
	).toThrow(/CHECK constraint failed/)
	expect(await reserve()).toBe(false)
	sqlite.exec(`UPDATE community_listings SET deleted_at = NULL`)
	expect(await getCommunityListingPresence(db, listingId)).toBe('live')
	expect(await reserve()).toBe(true)
	sqlite.exec(`UPDATE community_listings SET deleted_at = CURRENT_TIMESTAMP`)
	expect(await deleteCommunityListing(db, { listingId })).toBe(false)
	expect(await getCommunityListingPresence(db, listingId)).toBe('tombstone')
	expect(await reserve()).toBe(false)
	expect(await listCommunityReports(db, { status: 'open' })).toMatchObject([
		{ pendingAction: 'delete', awaitingRestoration: true },
	])
	sqlite.exec(`DELETE FROM community_listings WHERE id = 'listing-1'`)
	expect(await reserve()).toBe(true)
	expect(await listCommunityReports(db, { status: 'open' })).toMatchObject([
		{ pendingAction: 'delete', awaitingRestoration: false },
	])
	expect(await deleteCommunityListing(db, { listingId })).toBe(false)
	expect(await getCommunityListingPresence(db, listingId)).toBe('missing')
})
