import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	enqueuePackageApprovalRequest,
	getPackageApprovalRequest,
} from './approval-requests-repo.ts'

function setup(sqlite: DatabaseSync) {
	sqlite.exec(`CREATE TABLE saved_packages (id TEXT PRIMARY KEY);
		INSERT INTO saved_packages VALUES ('pkg')`)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0132-package-approval-requests.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	return createD1FromSqlite(sqlite)
}

const input = {
	packageId: 'pkg',
	ownerUserId: 'owner',
	reason: 'credential_needs_changed',
	pendingCommit: 'new',
	baseCommit: null,
	requestedByUserId: 'first',
	details: { upload: 'original' },
} as const

test.each([null, 'base'])(
	'concurrent duplicates share one pending request with base %s',
	async (baseCommit) => {
		using sqlite = new DatabaseSync(':memory:')
		const db = setup(sqlite)
		const [first, second] = await Promise.all([
			enqueuePackageApprovalRequest(db, { ...input, baseCommit }),
			enqueuePackageApprovalRequest(db, {
				...input,
				baseCommit,
				requestedByUserId: 'second',
				details: { upload: 'other' },
			}),
		])
		expect(second).toEqual(first)
		expect(await getPackageApprovalRequest(db, first)).toEqual(first)
		expect(
			sqlite.prepare('SELECT id FROM package_approval_requests').all(),
		).toEqual([{ id: first.id }])
	},
)

test.each([
	{ baseCommit: 'different' },
	{ pendingCommit: 'different' },
	{ replaceSameCommitDetails: true, requestedByUserId: 'second' },
	{
		replaceSameCommitDetails: true,
		details: { externalPublish: { assetsDigest: 'different' } },
	},
])(
	'a replacement upload keeps the request ID until the commit, requester or digest changes (%j)',
	async (change) => {
		using sqlite = new DatabaseSync(':memory:')
		const db = setup(sqlite)
		const [first, replacement] = await Promise.all([
			enqueuePackageApprovalRequest(db, input),
			enqueuePackageApprovalRequest(db, {
				...input,
				replaceSameCommitDetails: true,
				details: { upload: 'replacement' },
			}),
		])
		expect(replacement).toEqual({
			...first,
			details: { upload: 'replacement' },
		})
		const next = await enqueuePackageApprovalRequest(db, {
			...input,
			...change,
		})
		expect(next.id).not.toBe(first.id)
		expect(next.requestedByUserId).toBe(
			{ ...input, ...change }.requestedByUserId,
		)
		expect(await getPackageApprovalRequest(db, first)).toMatchObject({
			status: 'superseded',
		})
	},
)
