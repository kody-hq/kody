import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	countOpenPackageMergeRequests,
	getPackageMergeRequest,
	insertPackageMergeRequest,
	listPackageMergeRequests,
	refreshPackageMergeRequestHead,
	resolvePackageMergeRequest,
	updatePackageMergeRequestDraft,
} from './merge-requests-repo.ts'

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO saved_packages
				(id, user_id, name, kody_id, description, source_id)
			VALUES ('package-1', 'owner-1', '@owner/pkg', 'pkg', '', 'source-1')`,
		)
		.run()
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

test('merge request repo scopes reads and allows only one open request per branch', async () => {
	const { sqlite, db } = createDb()
	const request = await insertPackageMergeRequest(db, {
		id: 'request-1',
		packageId: 'package-1',
		ownerUserId: 'owner-1',
		branch: 'agent/fix',
		baseCommit: 'base-1',
		headCommit: 'head-1',
		title: 'Fix it',
		description: 'Details',
		requestedByUserId: 'person-1',
		now: '2026-01-01T00:00:00.000Z',
	})

	expect(request).toMatchObject({
		id: 'request-1',
		status: 'open',
		requestedByUserId: 'person-1',
	})
	await expect(
		insertPackageMergeRequest(db, {
			packageId: 'package-1',
			ownerUserId: 'owner-1',
			branch: 'agent/fix',
			baseCommit: 'base-1',
			headCommit: 'head-2',
			title: 'Duplicate',
			description: '',
			requestedByUserId: 'person-2',
		}),
	).resolves.toBeNull()
	await expect(
		getPackageMergeRequest(db, {
			id: 'request-1',
			packageId: 'package-1',
			ownerUserId: 'other-owner',
		}),
	).resolves.toBeNull()

	await expect(
		updatePackageMergeRequestDraft(db, {
			id: 'request-1',
			packageId: 'package-1',
			ownerUserId: 'owner-1',
			title: 'Updated',
			description: 'Updated details',
		}),
	).resolves.toBe(true)
	await expect(
		refreshPackageMergeRequestHead(db, {
			id: 'request-1',
			packageId: 'package-1',
			ownerUserId: 'owner-1',
			headCommit: 'head-2',
		}),
	).resolves.toBe(true)
	await expect(
		resolvePackageMergeRequest(db, {
			id: 'request-1',
			packageId: 'package-1',
			ownerUserId: 'owner-1',
			status: 'closed',
			resolvedByUserId: 'person-1',
			rejectReason: 'closed',
		}),
	).resolves.toBe(true)
	await expect(
		insertPackageMergeRequest(db, {
			id: 'request-2',
			packageId: 'package-1',
			ownerUserId: 'owner-1',
			branch: 'agent/fix',
			baseCommit: 'base-1',
			headCommit: 'head-2',
			title: 'Reopened',
			description: '',
			requestedByUserId: 'person-1',
		}),
	).resolves.toMatchObject({ id: 'request-2', status: 'open' })

	await expect(
		listPackageMergeRequests(db, {
			packageId: 'package-1',
			ownerUserId: 'owner-1',
			status: 'open',
		}),
	).resolves.toMatchObject([{ id: 'request-2' }])
	await expect(
		countOpenPackageMergeRequests(db, {
			packageId: 'package-1',
			ownerUserId: 'owner-1',
		}),
	).resolves.toBe(1)
	await expect(
		countOpenPackageMergeRequests(db, {
			packageId: 'package-1',
			ownerUserId: 'other-owner',
		}),
	).resolves.toBe(0)
	expect(
		sqlite
			.prepare(
				`SELECT head_commit, title, description, status, reject_reason
				FROM package_merge_requests WHERE id = 'request-1'`,
			)
			.get(),
	).toEqual({
		head_commit: 'head-2',
		title: 'Updated',
		description: 'Updated details',
		status: 'closed',
		reject_reason: 'closed',
	})
})

test('resolving a merged request records the base used for the merge', async () => {
	const { sqlite, db } = createDb()
	await insertPackageMergeRequest(db, {
		id: 'request-merge-base',
		packageId: 'package-1',
		ownerUserId: 'owner-1',
		branch: 'agent/fix',
		baseCommit: 'opening-base',
		headCommit: 'head-1',
		title: 'Fix it',
		description: '',
		requestedByUserId: 'person-1',
	})

	await expect(
		resolvePackageMergeRequest(db, {
			id: 'request-merge-base',
			packageId: 'package-1',
			ownerUserId: 'owner-1',
			status: 'merged',
			mergedCommit: 'merged-1',
			baseCommit: 'merge-time-base',
		}),
	).resolves.toBe(true)
	expect(
		sqlite
			.prepare(
				`SELECT base_commit, merged_commit, status
				FROM package_merge_requests WHERE id = 'request-merge-base'`,
			)
			.get(),
	).toEqual({
		base_commit: 'merge-time-base',
		merged_commit: 'merged-1',
		status: 'merged',
	})
})
