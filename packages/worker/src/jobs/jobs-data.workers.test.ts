import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import { createJobStorageId } from '@kody-internal/shared/jobs/storage-id.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { jobsService } from './jobs-data.ts'

// Use the full Workers pool. The repository suite runs with D1 only.
test('the Jobs binding checks visibility and stale writes across edits and workspace moves', async () => {
	const service = jobsService(env)
	if (!service) throw new Error('Expected the Jobs test worker.')
	const userId = ownerIdFromStored('org-binding')
	const at = '2026-04-20T12:00:00.000Z'
	const packageId = crypto.randomUUID()
	const jobId = buildPackageJobId(packageId, 'daily')
	const key = { userId, jobId }
	const callerContextJson = JSON.stringify({ storageContext: { packageId } })
	await service.insertJob({
		userId,
		callerContextJson,
		job: {
			version: 1,
			id: jobId,
			userId,
			name: 'daily',
			sourceId: 'source',
			publishedCommit: 'first',
			storageId: createJobStorageId(jobId),
			schedule: { type: 'interval', every: '1h' },
			timezone: 'UTC',
			enabled: true,
			killSwitchEnabled: false,
			expiresAt: null,
			createdAt: at,
			updatedAt: at,
			nextRunAt: at,
			runCount: 0,
			successCount: 0,
			errorCount: 0,
		},
	})
	const expected = await service.getJobById(key)
	if (!expected) throw new Error('Expected a job before the edit.')
	const scope = { userId, packageId, visibleJobIds: [jobId] }
	expect(await service.listScopedJobsForUser(scope)).toEqual([expected])
	expect(
		await service.listScopedJobsForUser({ ...scope, packageId: 'other' }),
	).toEqual([])
	expect(
		await service.listScopedJobsForUser({ ...scope, visibleJobIds: [] }),
	).toEqual([])
	expect(
		await service.updateJobIfCurrent({
			userId,
			expected,
			callerContextJson,
			job: { ...expected.record, enabled: false },
		}),
	).toBe(true)
	// All requests use the same timestamp. The snapshot must cross the RPC boundary.
	expect(
		await service.refreshPackageJobIdentityIfCurrent({
			...key,
			expected,
			callerContextJson,
			sourceId: 'source',
			publishedCommit: 'stale',
			updatedAt: at,
		}),
	).toBe(false)
	expect(await service.deleteJobIfCurrent({ ...key, expected })).toBe(false)
	const toUserId = ownerIdFromStored('org-destination')
	expect(
		await service.transferJobsOwnerIfCurrent({
			fromUserId: userId,
			toUserId,
			updatedAt: at,
			transferId: 'move',
			jobs: [
				{
					jobId,
					expectedCallerContextJson: callerContextJson,
					callerContextJson,
				},
			],
		}),
	).toEqual({ transferred: 1 })
	// An old grant must not expose a job after it moves to a different workspace.
	expect(await service.listScopedJobsForUser(scope)).toEqual([])
	expect(await service.getJobById({ userId: toUserId, jobId })).toMatchObject({
		owner_transfer_id: 'move',
		enabled: 0,
		published_commit: 'first',
	})
})
