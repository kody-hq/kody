import { expect, test } from 'vitest'
import {
	findSoakRecordCandidates,
	isContractMigration,
	isRecordedSoak,
} from './migration-contract.ts'

test.each([
	'ALTER TABLE "items" RENAME COLUMN "state" TO "status";',
	'ALTER TABLE main.[items] RENAME TO new_items;',
	'ALTER TABLE items DROP /* old shape */ COLUMN expired;',
	'DROP TABLE IF EXISTS legacy;',
])('detects contract SQL: %s', (sql) => {
	expect(isContractMigration(sql)).toBe(true)
})

test.each([
	'ALTER TABLE items ADD COLUMN status TEXT;',
	"INSERT INTO logs VALUES ('DROP TABLE items');",
	'-- DROP TABLE items;\nCREATE TABLE example (id TEXT);',
])('allows expand SQL: %s', (sql) => {
	expect(isContractMigration(sql)).toBe(false)
})

test('requires evidence and a finished dual-accept window on the trusted base', () => {
	const record = {
		startedAt: '2026-11-20T00:00:00Z',
		endedAt: '2026-11-27T00:00:00Z',
		dualAccept: 'Readers accept both names; writers populate both.',
		evidence: 'https://example.com/verification',
	}
	expect(isRecordedSoak(record, Date.parse('2026-11-29T00:00:00Z'))).toBe(true)
	expect(isRecordedSoak(record, Date.parse('2026-11-26T00:00:00Z'))).toBe(false)
	expect(isRecordedSoak({ ...record, evidence: '' }, Date.now())).toBe(false)
	expect(isRecordedSoak({ ...record, dualAccept: '' }, Date.now())).toBe(false)
})

test('matches soak records by exact path or by migration slug after a prefix renumber', () => {
	const baseSoaks = [
		'tools/migration-soaks/packages/worker/migrations/0423-drop-legacy.sql.json',
		'tools/migration-soaks/packages/worker/migrations/0430-other.sql.json',
		'tools/migration-soaks/packages/other/migrations/0425-drop-legacy.sql.json',
	]
	expect(
		findSoakRecordCandidates(
			'packages/worker/migrations/0425-drop-legacy.sql',
			baseSoaks,
		),
	).toEqual([
		'tools/migration-soaks/packages/worker/migrations/0423-drop-legacy.sql.json',
	])
	expect(
		findSoakRecordCandidates(
			'packages/worker/migrations/0423-drop-legacy.sql',
			[
				'tools/migration-soaks/packages/worker/migrations/drop-legacy.sql.json',
				...baseSoaks,
			],
		),
	).toEqual([
		'tools/migration-soaks/packages/worker/migrations/0423-drop-legacy.sql.json',
		'tools/migration-soaks/packages/worker/migrations/drop-legacy.sql.json',
	])
	expect(
		findSoakRecordCandidates(
			'packages/worker/migrations/0425-unrecorded.sql',
			baseSoaks,
		),
	).toEqual([])
})
